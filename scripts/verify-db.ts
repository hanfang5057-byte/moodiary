import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import postgres from 'postgres';

const directory = 'src/db/migrations';
const migrations = readdirSync(directory)
  .filter((file) => file.endsWith('.sql'))
  .toSorted();
const upgrade = migrations.indexOf('0003_user_sessions.sql');
assert.ok(upgrade > 0);
const scripts = migrations.map((file) => readFileSync(directory + '/' + file, 'utf8'));
const roles = 'create role anon; create role authenticated; create role service_role;';
const login = (user: string) =>
  `select p1_session_create('test','${user}','code-${user}','${user}',now()+interval '1 hour')->>'accountKey' as id`;
const toggle = (id: string, rev: number, enabled: boolean) =>
  `select p1_permission_set('${id}',${enabled},${rev})`;
const append = (id: string, rev: number, key: string) =>
  `select p1_append('${id}',${rev},'${key}','digest','2026-12-28',null,'same','2026-12-28T00:00:00Z','{}') as receipt`;

const db = new PGlite();
async function scalar(sql: string) {
  const value = (await db.query<{ id: string }>(sql)).rows[0]?.id;
  assert.ok(value);
  return value;
}
const storage = new Map<string, unknown>();
const source = readFileSync('dist/miniprogram/skills/journal/apis/appendEntry.js', 'utf8').replace(
  'resolveServiceApiBase("")',
  'resolveServiceApiBase("https://test.invalid")',
);
const payload = { day: '2026-12-28', time: null, text: 'same' };
interface Request {
  url: string;
  header: Record<string, string>;
  success(response: { statusCode: number; data: unknown }): void;
  fail(reason: { errMsg: string }): void;
}
interface Receipt {
  entryId?: string;
  retryKey?: string;
  code?: string;
}
let user = 'a';
let loseResponse = false;
let delayed: (() => void) | undefined;
let hold = false;
let committed = '';
async function request(options: Request) {
  const account = (
    await db.query<{ session: { accountKey: string; revision: number; writeEnabled: boolean } }>(
      'select p1_session_lookup($1) as session',
      [user],
    )
  ).rows[0]?.session;
  assert.ok(account);
  if (options.url.endsWith('/session')) {
    const { accountKey, revision, writeEnabled } = account;
    options.success({
      statusCode: 200,
      data: {
        accountKey,
        revision,
        writeEnabled,
        token: user,
        zone: 'Asia/Shanghai',
        today: payload.day,
        expiresAt: '2030-01-01T00:00:00.000Z',
      },
    });
    return;
  }
  assert.ok(options.url.endsWith('/entries/append'));
  const key = options.header['Idempotency-Key'];
  assert.ok(key && /^op_[0-9a-f]{32}$/.test(key));
  try {
    const data = (
      await db.query<{ receipt: { entryId: string } }>(
        append(account.accountKey, account.revision, key),
      )
    ).rows[0]?.receipt;
    assert.ok(data);
    committed = data.entryId;
    if (hold) {
      hold = false;
      delayed = () => options.success({ statusCode: 201, data });
    } else if (loseResponse) options.fail({ errMsg: 'timeout' });
    else options.success({ statusCode: 201, data });
  } catch (error) {
    assert.match(String(error), /WRITE_DISABLED/);
    options.success({
      statusCode: 403,
      data: { error: { code: 'WRITE_DISABLED', retryable: false }, requestId: 'denied' },
    });
  }
}
function restart() {
  const client: {
    appendEntry?: (
      input: typeof payload & { operation?: string },
    ) => Promise<{ structuredContent: Receipt }>;
  } = {};
  runInNewContext(source, {
    exports: client,
    wx: {
      login: (options: { success: (result: { code: string }) => void }) =>
        options.success({ code: 'test' }),
      request,
      getStorageSync: (key: string) => storage.get(key),
      setStorageSync: (key: string, value: unknown) => storage.set(key, structuredClone(value)),
      getRandomValues: (options: { success: (value: { randomValues: Buffer }) => void }) =>
        options.success({ randomValues: randomBytes(16) }),
    },
  });
  const { appendEntry } = client;
  assert.ok(appendEntry);
  return async (operation?: string) =>
    (await appendEntry(operation ? { ...payload, operation } : payload)).structuredContent;
}
try {
  await db.exec(roles);
  for (const sql of scripts.slice(0, upgrade)) await db.exec(sql);
  const legacy = await scalar(
    "select p1_session_create('test','a','old','legacy','reader',now()+interval '1 hour')->>'accountKey' as id",
  );
  for (const sql of scripts.slice(upgrade)) await db.exec(sql);
  const a = await scalar(login('a'));
  assert.equal(a, legacy);
  const b = await scalar(login('b'));
  assert.notEqual(a, b);
  for (const sql of scripts) await db.exec(sql);
  assert.equal(await scalar("select p1_session_lookup('a')->>'accountKey' as id"), a);
  assert.equal(await scalar("select (p1_session_lookup('legacy') is null)::text as id"), 'true');
  assert.equal(
    await scalar(
      "select count(*)::text as id from pg_class where relnamespace='public'::regnamespace and relname in ('entries','receipts','sessions','accounts','media','used_login_codes') and relrowsecurity",
    ),
    '6',
  );
  for (const role of ['anon', 'authenticated']) {
    await db.exec('set role ' + role);
    for (const sql of [
      "select p1_session_lookup('a')",
      'select * from entries',
      append(a, 1, 'x'),
      toggle(a, 0, true),
    ])
      await assert.rejects(db.query(sql), /permission denied/);
    await db.exec('reset role');
  }
  await db.exec('set role service_role');
  const casOwner = await scalar(login('cas'));
  // A delayed request and an explicit retry cannot both commit at the same revision.
  for (const [revision, enabled] of [
    [0, true],
    [1, false],
  ] as const) {
    const sql = toggle(casOwner, revision, enabled);
    await db.query(sql);
    await assert.rejects(db.query(sql), /REVISION_CONFLICT/);
  }
  await db.query(toggle(a, 0, true));
  await db.query(toggle(b, 0, true));
  let submit = restart();
  loseResponse = true;
  const first = (await submit()).retryKey;
  assert.ok(first && committed);
  const receipt = committed;
  loseResponse = false;
  await db.query(toggle(a, 1, false));
  user = 'b';
  const other = await submit();
  assert.ok(other.entryId && other.entryId !== receipt);
  assert.equal((await submit(first)).code, 'KEY_CONFLICT');
  await assert.rejects(
    db.query(`select p1_day_window('${b}','2026-12-28',1,20,'${receipt}',null,null,null,null)`),
    /NOT_FOUND/,
  );
  user = 'a';
  const denied = await submit(first);
  assert.equal(denied.code, 'WRITE_DISABLED');
  assert.equal(denied.retryKey, first);
  await db.query(toggle(a, 2, true));
  await assert.rejects(db.query(append(a, 1, first)), /FORBIDDEN/);
  submit = restart();
  assert.equal((await submit(first)).entryId, receipt);
  async function counts(expected: number) {
    await db.exec('reset role');
    for (const table of ['entries', 'receipts'])
      assert.equal(
        await scalar(`select count(*)::text as id from ${table} where owner='${a}'`),
        String(expected),
      );
    await db.exec('set role service_role');
  }
  await counts(1);
  hold = true;
  const late = submit('new');
  loseResponse = true;
  const second = (await submit('new')).retryKey;
  assert.ok(second && delayed);
  const secondId = committed;
  delayed();
  const one = await late;
  loseResponse = false;
  const two = await submit(second);
  assert.equal(two.entryId, secondId);
  assert.ok(one.entryId && two.entryId);
  assert.equal(new Set([one.entryId, two.entryId, receipt]).size, 3);
  await counts(3);
  loseResponse = true;
  const pending = (await submit()).retryKey;
  assert.ok(pending);
  for (let i = 1; i < 50; i++) assert.ok((await submit('new')).retryKey);
  loseResponse = false;
  assert.equal((await submit('new')).code, 'UNAVAILABLE');
  await counts(53);
  assert.ok((await submit(pending)).entryId);
  await counts(53);
  assert.ok((await submit('new')).entryId);
  await counts(54);
  process.stdout.write(
    'Migration replay, access controls, operation recovery and receipt counts passed\n',
  );
} finally {
  await db.close();
}

const connect = () =>
  postgres('postgres://postgres:ci-only@127.0.0.1:5432/little_days_ci', {
    max: 1,
    onnotice: () => undefined,
  });
if (process.env.LITTLE_DAYS_CI_POSTGRES === '1') {
  const writer = connect();
  const rival = connect();
  try {
    await writer.unsafe(roles).simple();
    for (const sql of scripts) await writer.unsafe(sql).simple();
    const account = await writer.unsafe<{ id: string }[]>(login('lock'));
    const owner = account[0]?.id;
    assert.ok(owner);
    await writer.unsafe(toggle(owner, 0, true));
    await rival.unsafe("set lock_timeout='250ms'");
    for (const [first, second] of [
      [append(owner, 1, 'one'), toggle(owner, 1, false)],
      [toggle(owner, 3, false), append(owner, 3, 'two')],
    ] as const) {
      await writer.begin(async (tx) => {
        await tx.unsafe(first);
        await assert.rejects(rival.unsafe(second), { code: '55P03' });
      });
      if (first.includes('p1_append')) {
        await rival.unsafe(second);
        await writer.unsafe(toggle(owner, 2, true));
      } else await assert.rejects(rival.unsafe(second), /WRITE_DISABLED/);
    }
    for (const table of ['entries', 'receipts'])
      assert.equal((await writer.unsafe('select count(*)::int as n from ' + table))[0]?.n, 1);
    process.stdout.write('PostgreSQL append/revoke locks passed in both orders');
  } finally {
    await Promise.all([writer.end(), rival.end()]);
  }
}
