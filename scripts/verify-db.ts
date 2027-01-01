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
const upgrade = migrations.indexOf('0004_account_sessions.sql');
assert.ok(upgrade > 0);
const scripts = migrations.map((file) => readFileSync(directory + '/' + file, 'utf8'));
const roles = 'create role anon; create role authenticated; create role service_role;';
const login = (user: string) =>
  `select p1_session_create('test','${user}','code-${user}','${user}',now()+interval '1 hour')->>'accountKey' as id`;
const append = (id: string, key: string) =>
  `select p1_append('${id}','${key}','digest','2026-12-28',null,'same','2026-12-28T00:00:00Z','{}') as receipt`;

const db = new PGlite();
async function scalar(sql: string) {
  const value = (await db.query<{ id: string }>(sql)).rows[0]?.id;
  assert.ok(value);
  return value;
}
const storage = new Map<string, unknown>();
const source = readFileSync('dist/miniprogram/skills/journal/index.js', 'utf8').replace(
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
  content?: string;
}
let user = 'a';
let loseResponse = false;
let delayed: (() => void) | undefined;
let hold = false;
let committed = '';
async function request(options: Request) {
  const account = (
    await db.query<{ session: { accountKey: string } }>('select p1_session_lookup($1) as session', [
      user,
    ])
  ).rows[0]?.session;
  assert.ok(account);
  if (options.url.endsWith('/session')) {
    const { accountKey } = account;
    options.success({
      statusCode: 200,
      data: {
        accountKey,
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
  const data = (await db.query<{ receipt: { entryId: string } }>(append(account.accountKey, key)))
    .rows[0]?.receipt;
  assert.ok(data);
  committed = data.entryId;
  if (hold) {
    hold = false;
    delayed = () => options.success({ statusCode: 201, data });
  } else if (loseResponse) options.fail({ errMsg: 'timeout' });
  else options.success({ statusCode: 201, data });
}
function restart() {
  const client: {
    appendEntry?: (input: Record<string, unknown>) => Promise<{
      content: ReadonlyArray<{ text?: string }>;
      structuredContent: Receipt;
    }>;
  } = {};
  runInNewContext(source, {
    wx: {
      modelContext: {
        createSkill: () => ({
          registerAPI(name: string, handler: NonNullable<typeof client.appendEntry>) {
            assert.equal(name, 'append_entry');
            client.appendEntry = handler;
          },
        }),
      },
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
  return async (operation?: string, overrides: Record<string, unknown> = {}) => {
    const result = await appendEntry({
      ...payload,
      ...overrides,
      ...(operation ? { operation } : {}),
    });
    return { ...result.structuredContent, content: result.content[0]?.text ?? '' };
  };
}
try {
  await db.exec(roles);
  for (const sql of scripts.slice(0, upgrade)) await db.exec(sql);
  // Simulate a previously deployed scoped session, including a disabled account.
  await db.exec(`
    alter table accounts add column write_enabled boolean default false, add column revision integer default 0;
    alter table sessions add column scope text, add column issued_revision integer default 0;
  `);
  const legacy = await scalar(
    "insert into accounts(app_id,openid,zone) values ('test','a','UTC') returning id",
  );
  await db.query(
    "insert into sessions(token_hash,account_id,scope,expires_at) values ('legacy',$1,'reader',now()+interval '1 hour')",
    [legacy],
  );
  for (const sql of scripts.slice(upgrade)) await db.exec(sql);
  const a = await scalar(login('a'));
  assert.equal(a, legacy);
  assert.equal(await scalar("select p1_session_lookup('a')->>'zone' as id"), 'Asia/Shanghai');
  assert.equal(
    await scalar(
      "select count(*)::text as id from information_schema.columns where table_schema='public' and table_name in ('accounts','sessions') and column_name in ('scope','issued_revision','revision','write_enabled')",
    ),
    '0',
  );
  const b = await scalar(login('b'));
  assert.notEqual(a, b);
  assert.equal(await scalar("select p1_read_session('a')->>'committedSeq' as id"), '0');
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
      "select p1_read_session('a')",
      `select p1_account_summary('${a}')`,
      `select p1_month_days('${a}','2026-12-01')`,
      `select p1_helper_account_summary_stats('${a}')`,
      'select * from entries',
      append(a, 'x'),
      login('anonymous'),
      "select p2_media_read_target('00000000-0000-4000-8000-000000000000','00000000-0000-4000-8000-000000000001')",
      "select p2_media_cleanup('00000000-0000-4000-8000-000000000000','2030-01-01T00:00:00Z')",
      "select p2_media_stage_object('00000000-0000-4000-8000-000000000000','staging','2030-01-02T00:00:00Z')",
      "select p2_media_cleanup_mark('00000000-0000-4000-8000-000000000000','staging','2030-01-01T00:00:00Z')",
      "select p2_media_cleanup_ack('00000000-0000-4000-8000-000000000000','staging')",
    ])
      await assert.rejects(db.query(sql), /permission denied/);
    await db.exec('reset role');
  }
  await db.exec('set role service_role');
  await assert.rejects(
    db.query(`select p1_helper_account_summary_stats('${a}')`),
    /permission denied/,
  );
  assert.equal(await scalar(`select p1_account_summary('${a}')->>'dayCount' as id`), '0');
  assert.equal(
    await scalar(
      "select (p1_account_summary('00000000-0000-4000-8000-000000000000') is null)::text as id",
    ),
    'true',
  );
  let submit = restart();
  loseResponse = true;
  const first = (await submit()).retryKey;
  assert.ok(first && committed);
  const receipt = committed;
  loseResponse = false;
  user = 'b';
  const other = await submit();
  assert.ok(other.entryId && other.entryId !== receipt);
  assert.equal((await submit(first)).code, 'KEY_CONFLICT');
  await assert.rejects(
    db.query(`select p1_day_window('${b}','2026-12-28',1,20,'${receipt}',null,null,null,null)`),
    /NOT_FOUND/,
  );
  user = 'a';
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
  assert.equal(
    await scalar(
      `select (p1_month_days('${a}','2026-12-01') = '[{"day":"2026-12-28","count":3}]'::jsonb)::text as id`,
    ),
    'true',
  );
  assert.equal(await scalar(`select p1_month_days('${a}','2027-01-01')::text as id`), '[]');
  assert.equal(await scalar("select p1_read_session('a')->>'committedSeq' as id"), '3');
  assert.equal(await scalar("select (p1_read_session('missing') is null)::text as id"), 'true');
  assert.equal(await scalar(`select p1_account_summary('${a}')->>'dayCount' as id`), '1');
  assert.equal(await scalar(`select p1_account_summary('${a}')->>'latestDay' as id`), payload.day);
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
  loseResponse = true;
  const lost = await submit('new');
  const lostKey = lost.retryKey;
  assert.ok(lostKey && committed);
  const lostId = committed;
  loseResponse = false;
  const invalidTime = await submit(lostKey, { time: '8:00' });
  assert.equal(invalidTime.code, 'INVALID_INPUT');
  assert.equal(invalidTime.retryKey, lostKey);
  assert.ok(invalidTime.content?.includes('本次调用未发送'));
  assert.ok(invalidTime.content?.includes('原记录结果尚未确认'));
  assert.ok(invalidTime.content?.includes(`原操作键：${lostKey}`));
  const emptyText = await submit(lostKey, { text: '   ' });
  assert.equal(emptyText.code, 'INVALID_INPUT');
  assert.ok(emptyText.content?.includes(`原操作键：${lostKey}`));
  const duplicate = await submit(lostKey, { image1: '/tmp/a.jpg', image2: '/tmp/a.jpg' });
  assert.equal(duplicate.code, 'INVALID_INPUT');
  assert.ok(duplicate.content?.includes(`原操作键：${lostKey}`));
  const malformed = await submit('op_bad', { time: '8:00' });
  assert.equal(malformed.code, 'INVALID_INPUT');
  assert.equal(malformed.retryKey, undefined);
  assert.ok(!malformed.content?.includes('op_bad'));
  assert.equal(committed, lostId);
  const recovered = await submit(lostKey);
  assert.equal(recovered.entryId, lostId);
  await counts(55);
  const mediaNow = '2030-01-01T00:00:00Z';
  const mediaExpires = '2030-01-02T00:00:00Z';
  const media1 = '33333333-3333-4333-8333-333333333333';
  const media2 = '44444444-4444-4444-8444-444444444444';
  const mediaExpired = '66666666-6666-4666-8666-666666666666';
  const mediaB = '77777777-7777-4777-8777-777777777777';
  const json = async <T>(sql: string): Promise<T | null> =>
    (await db.query<{ value: T | null }>(`select (${sql}) as value`)).rows[0]?.value ?? null;
  const commitMedia = async (
    owner: string,
    uploadKey: string,
    digest: string,
    id: string,
    operationKey: string,
    expiresAt: string,
  ) => {
    await db.query(`select p2_media_stage_object($1, $2, $3::timestamptz)`, [
      owner,
      `media/${id}/original`,
      expiresAt,
    ]);
    return db.query<{ result: { created: boolean; media: unknown } }>(
      `select p2_media_upload_commit(
        $1, $2, $3, $4, $5, $6, 'image', 'photo.jpg', 'image/jpeg', 4, false, 100, 200, null,
        $7::timestamptz, $8::timestamptz
      ) as result`,
      [owner, uploadKey, digest, id, operationKey, `media/${id}/original`, expiresAt, mediaNow],
    );
  };
  assert.deepEqual(await json(`p2_media_cleanup('${a}','${mediaNow}')`), []);
  assert.equal(await json(`p2_media_upload_lookup('${a}','up_a_1','dg_a_1','${mediaNow}')`), null);
  const committed1 = await commitMedia(a, 'up_a_1', 'dg_a_1', media1, 'op_media_a', mediaExpires);
  assert.deepEqual(committed1.rows[0]?.result, {
    created: true,
    media: {
      id: media1,
      kind: 'image',
      name: 'photo.jpg',
      mime: 'image/jpeg',
      bytes: 4,
      hasThumb: false,
      width: 100,
      height: 200,
    },
  });
  const replayed = await json<{ id: string }>(
    `p2_media_upload_lookup('${a}','up_a_1','dg_a_1','${mediaNow}')`,
  );
  assert.equal(replayed?.id, media1);
  await assert.rejects(
    db.query(`select p2_media_upload_lookup('${a}','up_a_1','dg_changed','${mediaNow}')`),
    /KEY_CONFLICT/,
  );
  await assert.rejects(
    commitMedia(a, 'up_a_1', 'dg_changed', media2, 'op_media_a', mediaExpires),
    /KEY_CONFLICT/,
  );
  assert.equal(await json(`p2_media_read_target('${a}','${media1}')`), null);

  const committed2 = await commitMedia(a, 'up_a_2', 'dg_a_2', media2, 'op_media_a', mediaExpires);
  assert.equal(committed2.rows[0]?.result.created, true);
  const mediaReceipt = await json<{ entryId: string }>(`p1_append(
    '${a}', 'op_media_a', 'dg_append_media', '2029-12-31', null, '带媒体', '${mediaNow}',
    array['${media2}']::uuid[]
  )`);
  assert.ok(mediaReceipt?.entryId);
  const mediaReplay = await json<{ entryId: string }>(`p1_append(
    '${a}', 'op_media_a', 'dg_append_media', '2029-12-31', null, '带媒体', '${mediaNow}',
    array['${media2}']::uuid[]
  )`);
  assert.equal(mediaReplay?.entryId, mediaReceipt.entryId);
  const target = await json<{ objectKey: string; mime: string; hasThumb: boolean }>(
    `p2_media_read_target('${a}','${media2}')`,
  );
  assert.deepEqual(target, {
    objectKey: `media/${media2}/original`,
    mime: 'image/jpeg',
    bytes: 4,
    hasThumb: false,
  });
  assert.equal(await json(`p2_media_read_target('${b}','${media2}')`), null);
  const boundReplay = await json<{ id: string }>(
    `p2_media_upload_lookup('${a}','up_a_2','dg_a_2','2031-01-01T00:00:00Z')`,
  );
  assert.equal(boundReplay?.id, media2);
  await assert.rejects(
    db.query(`select p2_media_upload_lookup('${a}','up_a_1','dg_a_1','2031-01-01T00:00:00Z')`),
    /EXPIRED/,
  );
  const cleaned = await json<string[]>(`p2_media_cleanup('${a}','2031-01-01T00:00:00Z')`);
  assert.deepEqual(cleaned, [`media/${media1}/original`]);
  assert.deepEqual(
    await json<string[]>(`p2_media_cleanup('${a}','2031-01-01T00:00:00Z')`),
    cleaned,
  );
  assert.equal(await json(`p2_media_cleanup_ack('${a}','media/${media1}/original')`), true);
  assert.deepEqual(await json<string[]>(`p2_media_cleanup('${a}','2031-01-01T00:00:00Z')`), []);
  await assert.rejects(
    db.query(`select p2_media_upload_lookup('${a}','up_a_1','dg_a_1','2031-01-01T00:00:00Z')`),
    /EXPIRED/,
  );
  assert.ok(await json(`p2_media_read_target('${a}','${media2}')`));

  const expiredCommit = await commitMedia(
    a,
    'up_a_expired',
    'dg_a_expired',
    mediaExpired,
    'op_media_expired',
    '2030-01-02T00:00:00Z',
  );
  assert.equal(expiredCommit.rows[0]?.result.created, true);
  await db.exec('reset role');
  const entriesBeforeExpired = await scalar(
    `select count(*)::text as id from entries where owner='${a}'`,
  );
  await db.exec('set role service_role');
  await assert.rejects(
    db.query(
      `select p1_append('${a}','op_media_expired','dg','2029-12-31',null,'过期','2030-01-03T00:00:00Z',array['${mediaExpired}']::uuid[])`,
    ),
    /EXPIRED/,
  );
  await db.exec('reset role');
  assert.equal(
    await scalar(`select count(*)::text as id from entries where owner='${a}'`),
    entriesBeforeExpired,
  );
  await db.exec('set role service_role');
  assert.deepEqual(await json<string[]>(`p2_media_cleanup('${a}','2031-01-01T00:00:00Z')`), [
    `media/${mediaExpired}/original`,
  ]);
  await assert.rejects(
    db.query(
      `select p1_append('${a}','op_media_expired','dg','2029-12-31',null,'过期','2030-01-03T00:00:00Z',array['${mediaExpired}']::uuid[])`,
    ),
    /EXPIRED/,
  );
  await assert.rejects(
    db.query(
      `select p1_append('${a}','op_other','dg','2029-12-31',null,'过期','2030-01-03T00:00:00Z',array['${mediaExpired}']::uuid[])`,
    ),
    /NOT_FOUND/,
  );
  assert.equal(await json(`p2_media_cleanup_ack('${a}','media/${mediaExpired}/original')`), true);
  await assert.rejects(
    db.query(
      `select p1_append('${a}','op_media_expired','dg','2029-12-31',null,'过期','2030-01-03T00:00:00Z',array['${mediaExpired}']::uuid[])`,
    ),
    /EXPIRED/,
  );
  await db.exec('reset role');
  assert.equal(
    await scalar(`select count(*)::text as id from entries where owner='${a}'`),
    entriesBeforeExpired,
  );
  await db.exec('set role service_role');
  const mediaBCommit = await commitMedia(b, 'up_b_1', 'dg_b_1', mediaB, 'op_b_media', mediaExpires);
  assert.equal(mediaBCommit.rows[0]?.result.created, true);
  await assert.rejects(
    db.query(
      `select p1_append('${a}','op_cross','dg_cross','2029-12-31',null,'越权','${mediaNow}',array['${mediaB}']::uuid[])`,
    ),
    /NOT_FOUND/,
  );
  assert.ok((await json(`p2_media_read_target('${b}','${mediaB}')`)) === null);
  assert.equal(await json(`p2_media_read_target('${a}','${mediaB}')`), null);
  process.stdout.write(
    'Migration replay, access controls, operation recovery, media lifecycle and receipt counts passed\n',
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
    await rival.unsafe("set lock_timeout='250ms'");
    const first = append(owner, 'one');
    const second = append(owner, 'two');
    await writer.begin(async (tx) => {
      await tx.unsafe(first);
      await assert.rejects(rival.unsafe(first), { code: '55P03' });
      await assert.rejects(rival.unsafe(second), { code: '55P03' });
    });
    const receipt = await rival.unsafe(first);
    assert.deepEqual(receipt[0]?.receipt, (await writer.unsafe(first))[0]?.receipt);
    await rival.unsafe(second);
    for (const table of ['entries', 'receipts'])
      assert.equal((await writer.unsafe('select count(*)::int as n from ' + table))[0]?.n, 2);
    assert.equal(
      (await writer.unsafe('select count(distinct seq)::int as n from entries'))[0]?.n,
      2,
    );
    process.stdout.write('PostgreSQL concurrent replay and independent append passed\n');
  } finally {
    await Promise.all([writer.end(), rival.end()]);
  }
}
