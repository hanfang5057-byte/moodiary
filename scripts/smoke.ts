import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { basename, join } from 'node:path';
import { Rolldown } from 'vite-plus/pack';
import { z } from 'zod';

function json(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}
const SKILL_MAX_BYTES = 16_000;
const MCP_MAX_BYTES = 24_000;
const { miniprogramRoot: root } = z
  .object({
    miniprogramRoot: z.literal('dist/miniprogram/'),
    setting: z.object({
      es6: z.literal(true),
      enhance: z.literal(true),
      useCompilerPlugins: z.tuple([z.literal('typescript')]),
    }),
  })
  .parse(json('project.config.json'));
const appConfig = z
  .object({
    renderer: z.literal('skyline'),
    componentFramework: z.literal('glass-easel'),
    lazyCodeLoading: z.literal('requiredComponents'),
    rendererOptions: z.object({
      skyline: z.object({
        defaultDisplayBlock: z.literal(true),
        defaultContentBox: z.literal(true),
        disableABTest: z.literal(true),
      }),
    }),
    tabBar: z.object({
      list: z.array(
        z.object({
          pagePath: z.string(),
          text: z.string(),
          iconPath: z.string(),
          selectedIconPath: z.string(),
        }),
      ),
    }),
    pages: z.array(z.string().min(1)).min(1),
    subPackages: z
      .array(
        z.object({
          root: z.literal('skills'),
          independent: z.literal(true),
          pages: z.array(z.string()).length(0),
        }),
      )
      .min(1),
    agent: z.object({
      skills: z
        .array(
          z.object({
            name: z.string().min(1),
            description: z.string().min(1),
            path: z.string().min(1),
          }),
        )
        .min(1),
    }),
    window: z.object({ navigationStyle: z.literal('custom') }),
  })
  .parse(json(join(root, 'app.json')));
const { pages } = appConfig;
assert.deepEqual(pages, [
  'pages/today/index',
  'pages/memories/index',
  'pages/account/index',
  'pages/search/index',
  'pages/detail/index',
  'pages/preferences/index',
  'pages/info/index',
]);
assert.deepEqual(
  appConfig.agent.skills.map((skill) => skill.path),
  ['skills/journal'],
);
// Execute the staged TS graph without emitting JS into the mini program.
async function stagedEntry(name: string) {
  const input = join(root, name + '.ts');
  assert.ok(existsSync(input), input);
  assert.ok(!existsSync(join(root, name + '.js')), name);
  const vendor = join(process.cwd(), root, 'miniprogram_npm/zod/index.js');
  assert.ok(existsSync(vendor));
  const build = await Rolldown.build({
    input,
    write: false,
    platform: 'browser',
    resolve: { alias: { zod: vendor } },
    output: { format: 'cjs', codeSplitting: false },
  });
  const chunk = build.output[0];
  assert.ok(chunk && chunk.type === 'chunk');
  for (const path of chunk.moduleIds) {
    if (path.startsWith('/')) assert.ok(path.startsWith(join(process.cwd(), root)), path);
  }
  return chunk.code;
}
async function checkRegistration(name: string, globalName: string): Promise<void> {
  let calls = 0;
  let dynamicCodeAttempts = 0;
  runInNewContext(
    await stagedEntry(name),
    {
      // WeChat may accept construction but return a non-callable object.
      Function: function DisabledFunction() {
        dynamicCodeAttempts++;
      },
      [globalName]: (options: unknown) => {
        assert.ok(options && typeof options === 'object');
        calls += 1;
      },
      module: { exports: {} },
      exports: {},
    },
    { timeout: 1000 },
  );
  assert.equal(calls, 1, name);
  assert.equal(dynamicCodeAttempts, 0, name + ' must initialize Zod without dynamic code');
}
await checkRegistration('app', 'App');
for (const page of [...pages, 'pages/index/index', 'pages/diag/index']) {
  await checkRegistration(page, 'Page');
  assert.ok(readFileSync(join(root, page + '.wxml'), 'utf8').trim());
  const styles = readFileSync(join(root, page + '.wxss'), 'utf8');
  assert.ok(styles.trim());
  assert.doesNotMatch(styles, /^\s*@import\b/m, page + ' must inline WXSS imports');
  if (pages.includes(page)) {
    assert.ok(styles.includes(readFileSync('src/miniprogram/reader/paper.wxss', 'utf8')), page);
  }
}
assert.deepEqual(
  appConfig.tabBar.list.map((tab) => tab.pagePath),
  pages.slice(0, 3),
);
assert.deepEqual(
  appConfig.tabBar.list.map((tab) => tab.text),
  ['今天', '回忆', '我的'],
);
for (const tab of appConfig.tabBar.list) {
  for (const icon of [tab.iconPath, tab.selectedIconPath])
    assert.ok(existsSync(join(root, icon)), icon);
}
for (const page of ['memories', 'account']) {
  const template = readFileSync(join(root, 'pages', page, 'index.wxml'), 'utf8');
  assert.match(
    template,
    /<scroll-view[^>]*>\s*<diary-paper\b[^>]*>[\s\S]+<\/diary-paper>\s*<\/scroll-view>/,
    page,
  );
  assert.ok(!template.includes('/assets/rings.png'), page);
}
assert.match(
  readFileSync(join(root, 'reader/paper.wxml'), 'utf8'),
  /<template name="header">\s*<image class="rings" src="\/assets\/rings\.png"/,
);
for (const reader of ['today', 'detail']) {
  const template = readFileSync(join(root, 'pages', reader, 'index.wxml'), 'utf8');
  const scroll = template.match(/<scroll-view\b[^>]*>/)?.[0] ?? '';
  assert.ok(!template.includes('/assets/rings.png'), reader);
  assert.match(scroll, /type="list"/, reader);
  assert.ok(scroll.includes(reader === 'today' ? '{{scrollHeight}}' : '{{height}}'), reader);
  assert.equal(template.match(/<scroll-view\b/g)?.length, 1);
  const content = template.split(scroll)[1]?.split('</scroll-view>')[0] ?? '';
  const row = '<view wx:for="{{entryViews}}" wx:key="entryId" id="entry-{{item.entryId}}"';
  assert.ok(content.includes(row), reader);
  const before = content.split(row)[0] ?? '';
  assert.match(before, /<template is="header"/, reader);
  const stack: string[] = [];
  for (const tag of before.matchAll(/<(\/?)([\w-]+)([^>]*)>/g)) {
    if (tag[1]) assert.equal(stack.pop(), tag[2]);
    else if (!tag[3]?.endsWith('/')) stack.push(tag[2] ?? '');
  }
  assert.ok(
    stack.every((tag) => tag === 'block'),
    reader,
  );
  assert.match(scroll, /\benhanced\b/, reader);
  assert.match(scroll, /\bbounces="\{\{false\}\}"/, reader);
}
// Sibling text nodes can occupy separate rows on Skyline devices.
assert.match(
  readFileSync(join(root, 'reader/paper.wxml'), 'utf8'),
  /<text\b[^>]*>\s*<text\b[^>]*wx:for="{{item\.parts}}"[^>]*>{{part\.value}}<\/text>\s*<\/text>/,
  'Search matches must share an inline text parent with surrounding text',
);

const todayTemplate = readFileSync(join(root, 'pages/today/index.wxml'), 'utf8');
assert.match(
  todayTemplate,
  /<view wx:if="\{\{view\.pageError \|\| view\.changeError\}\}" class="refresh-toast">/,
);
assert.match(
  todayTemplate,
  /<text class="refresh-toast-text">\{\{view\.pageError \|\| view\.changeError\}\}<\/text>/,
);
assert.match(todayTemplate, /<text class="refresh-toast-action" bindtap="onRetry">重试<\/text>/);
assert.equal(appConfig.window.navigationStyle, 'custom');
assert.ok(existsSync(join(root, 'assets/p0-media.png')));
const shellConfig = z
  .object({ component: z.literal(true) })
  .parse(json(join(root, 'components/page-shell/index.json')));
assert.equal(shellConfig.component, true);
for (const file of ['index.ts', 'index.wxml', 'index.wxss', 'index.json']) {
  assert.ok(existsSync(join(root, 'components/page-shell', file)));
}
const diagConfig = z
  .object({
    usingComponents: z.object({
      'page-shell': z.literal('../../components/page-shell/index'),
    }),
  })
  .parse(json(join(root, 'pages/diag/index.json')));
assert.equal(diagConfig.usingComponents['page-shell'], '../../components/page-shell/index');
const todayConfig = z
  .object({
    usingComponents: z.object({
      'page-shell': z.literal('../../components/page-shell/index'),
    }),
  })
  .parse(json(join(root, 'pages/today/index.json')));
assert.equal(todayConfig.usingComponents['page-shell'], '../../components/page-shell/index');
let componentRegistrations = 0;
runInNewContext(
  await stagedEntry('components/page-shell/index'),
  {
    Component: (options: unknown) => {
      assert.ok(options && typeof options === 'object');
      componentRegistrations += 1;
    },
    wx: {},
    getCurrentPages: () => [],
    module: { exports: {} },
    exports: {},
  },
  { timeout: 1000 },
);
assert.equal(componentRegistrations, 1);
assert.deepEqual(readdirSync('dist/makers').toSorted(), ['cloud-functions', 'edgeone.json', 'src']);
const edgeoneConfig = z
  .object({
    integrations: z.object({
      postgres: z.object({ migrations: z.literal('src/db/migrations') }),
    }),
  })
  .parse(json('dist/makers/edgeone.json'));
assert.equal(edgeoneConfig.integrations.postgres.migrations, 'src/db/migrations');
const expectedSkills = [
  {
    path: 'skills/validation',
    apis: ['probeRuntime', 'probeImage', 'probeAccount'],
  },
  {
    path: 'skills/journal',
    apis: ['append_entry'],
  },
];
for (const expected of expectedSkills) {
  const skillRoot = join(root, expected.path);
  assert.ok(
    readFileSync(join(skillRoot, 'SKILL.md')).byteLength <= SKILL_MAX_BYTES,
    `${expected.path}/SKILL.md 超过 16000 字节`,
  );
  const mcpConfig = z
    .object({ apis: z.array(z.record(z.string(), z.unknown())).min(1) })
    .parse(json(join(skillRoot, 'mcp.json')));
  const sizedMcp = JSON.stringify({
    ...mcpConfig,
    apis: mcpConfig.apis.map((api) =>
      Object.fromEntries(Object.entries(api).filter(([key]) => key !== 'outputSchema')),
    ),
  }).replace(/\s+/g, '');
  assert.ok(
    Buffer.byteLength(sizedMcp, 'utf8') <= MCP_MAX_BYTES,
    `${expected.path}/mcp.json 超过 24000 字节`,
  );
  const { apis } = z
    .object({ apis: z.array(z.object({ name: z.string().min(1) })).min(1) })
    .parse(mcpConfig);
  assert.deepEqual(
    apis.map((api) => api.name),
    expected.apis,
    expected.path,
  );
  for (const file of ['SKILL.md', 'index.js', 'mcp.json']) {
    assert.ok(existsSync(join(skillRoot, file)), `${expected.path}/${file}`);
  }
  const registeredSkillNames: string[] = [];
  const createdSkillPaths: string[] = [];
  runInNewContext(
    readFileSync(join(skillRoot, 'index.js'), 'utf8'),
    {
      wx: {
        modelContext: {
          createSkill: (path: string) => {
            createdSkillPaths.push(path);
            return {
              registerAPI: (name: string) => {
                registeredSkillNames.push(name);
              },
            };
          },
        },
      },
      module: { exports: {} },
      exports: {},
    },
    { timeout: 1000 },
  );
  assert.deepEqual(createdSkillPaths, [expected.path]);
  assert.deepEqual(registeredSkillNames, expected.apis);
}
// Makers detects the root function directory before running the Git build.
assert.ok(existsSync('cloud-functions/.little-days-generated'));
assert.ok(existsSync('dist/makers/cloud-functions/api/p0/identity.js'));
assert.ok(existsSync('dist/makers/cloud-functions/api/p0/transaction.js'));
assert.equal(existsSync('dist/makers/cloud-functions/api/v1/permission.js'), false);
for (const route of [
  'v1/session.js',
  'v1/account.js',
  'v1/entries/append.js',
  'v1/days/month.js',
  'v1/days/read.js',
  'v1/days/changes.js',
  'v1/search.js',
  'v1/media/upload.js',
  'v1/media/file.js',
]) {
  assert.ok(existsSync(join('dist/makers/cloud-functions/api', route)), route);
}
const url = new URL('../dist/makers/cloud-functions/api/health.js', import.meta.url);
const health = z
  .object({ onRequestGet: z.function({ input: [], output: z.instanceof(Response) }) })
  .parse(await import(url.href));
const response = health.onRequestGet();
assert.equal(response.status, 204);
assert.equal(response.body, null);
for (const file of readdirSync('src/miniprogram', { recursive: true, encoding: 'utf8' })) {
  if (['SKILL.md', 'mcp.json', 'AGENTS.md'].includes(basename(file))) {
    assert.deepEqual(readFileSync(join(root, file)), readFileSync(join('src/miniprogram', file)));
  }
}
for (const file of readdirSync('src/db/migrations', { recursive: true, encoding: 'utf8' })) {
  if (file.endsWith('.sql'))
    assert.deepEqual(
      readFileSync(join('dist/makers/src/db/migrations', file)),
      readFileSync(join('src/db/migrations', file)),
    );
}
for (const file of readdirSync('dist', { recursive: true, encoding: 'utf8' })) {
  if (file.endsWith('.ts')) assert.match(file, /^miniprogram\/(?!skills\/|miniprogram_npm\/)/);
  if (file.startsWith('miniprogram/') && file.endsWith('.js'))
    assert.match(file, /^miniprogram\/(?:skills|miniprogram_npm)\//);
  assert.doesNotMatch(file, /\.test\.|\.d\.ts$|tsconfig\.json$|(^|\/)\.env/);
  if (file.endsWith('.js') || file.endsWith('.ts')) {
    assert.doesNotMatch(
      readFileSync(join('dist', file), 'utf8'),
      /LITTLE_DAYS_BUILD_(?:API_BASE|E2E_READER_TOKEN|E2E_ACCOUNT_KEY|E2E_PREVIEW_COOKIE)/,
      `${file} 仍包含未替换的构建期地址占位符`,
    );
  }
}
process.stdout.write('Built mini program, cloud function and migrations verified.\n');
