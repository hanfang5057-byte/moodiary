import {
  cpSync,
  existsSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, join, sep } from 'node:path';
import { Rolldown } from 'vite-plus/pack';

process.chdir(join(import.meta.dirname, '..'));
const apiBase = process.env.LITTLE_DAYS_API_BASE ?? '';
if (apiBase !== '' && !/^https:\/\/\S+$/.test(apiBase.trim().replace(/\/+$/, ''))) {
  throw new Error('LITTLE_DAYS_API_BASE 必须是 https:// 开头的服务地址');
}
const apiBaseLiteral = JSON.stringify(apiBase);
const clientAssets = new Set([
  '.wxml',
  '.wxss',
  '.wxs',
  '.json',
  '.png',
  '.jpg',
  '.jpeg',
  '.svg',
  '.webp',
  '.gif',
  '.woff',
  '.woff2',
]);
// Skyline on Linux can drop imported rules. Expand local WXSS in cascade order.
function bundleWxss(file: string, ancestors: readonly string[] = []): string {
  if (ancestors.includes(file)) throw new Error('Circular WXSS import: ' + file);
  return readFileSync(file, 'utf8').replace(
    /^[ \t]*@import\s+(['"])([^'"]+\.wxss)\1\s*;/gm,
    (_, _quote: string, specifier: string) => {
      const target = join(specifier.startsWith('/') ? 'src/miniprogram' : dirname(file), specifier);
      if (!target.startsWith(join('src', 'miniprogram') + sep)) {
        throw new Error('WXSS import outside miniprogram: ' + specifier);
      }
      return bundleWxss(target, [...ancestors, file]);
    },
  );
}

rmSync('dist', { recursive: true, force: true });
const makers = 'dist/makers';
mkdirSync(join(makers, 'src/db/migrations'), { recursive: true });
const gitBuild = process.argv.includes('--makers');

// WeChat compiles the main package. Only npm and independent skill entries need standalone JS.
const client = 'dist/miniprogram';
async function bundleClient(input: string, file: string, vendor = false) {
  await Rolldown.build({
    input,
    platform: 'browser',
    transform: { target: 'es2018', define: { LITTLE_DAYS_BUILD_API_BASE: apiBaseLiteral } },
    output: {
      file,
      format: 'cjs',
      exports: vendor ? 'named' : 'auto',
      minify: vendor,
      codeSplitting: false,
    },
  });
}

function stageTypeScript(input: string, output: string) {
  let code = readFileSync(input, 'utf8');
  // shared moves from a sibling of miniprogram to a child of the package root.
  if (input.startsWith(join('src', 'miniprogram') + sep)) {
    code = code.replace(
      /(from |import )(['"])((?:\.\.\/)*)\.\.\/shared\//g,
      (_, prefix: string, quote: string, parents: string) =>
        prefix + quote + (parents || './') + 'shared/',
    );
  }
  if (input === join('src', 'miniprogram', 'config.ts')) {
    code = code
      .replace('declare const LITTLE_DAYS_BUILD_API_BASE: string;', '')
      .replaceAll('LITTLE_DAYS_BUILD_API_BASE', () => apiBaseLiteral);
  }
  writeFileSync(output, code);
}

if (!gitBuild) {
  await bundleClient(
    'node_modules/zod/index.js',
    join(client, 'miniprogram_npm/zod/index.js'),
    true,
  );
}

for (const directory of ['miniprogram', 'shared', 'cloud-functions/api', 'db/migrations']) {
  const root = join('src', directory);
  const main = directory === 'miniprogram';
  if (gitBuild && (main || directory === 'shared')) continue;
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (file.endsWith('.test.ts') || file.endsWith('.d.ts') || file === 'tsconfig.json') continue;
    const input = join(root, file);
    if (directory === 'db/migrations') {
      if (file.endsWith('.sql')) copyFileSync(input, join(makers, root, file));
      continue;
    }
    if (directory === 'cloud-functions/api') {
      if (file.endsWith('.ts'))
        await Rolldown.build({
          input,
          platform: 'node',
          transform: { target: 'node20' },
          output: {
            file: join(makers, directory, file.replace(/\.ts$/, '.js')),
            format: 'es',
            codeSplitting: false,
          },
        });
      continue;
    }
    const output = join(client, main ? '' : 'shared', file);
    if (file.endsWith('.ts')) {
      if (main && file.startsWith('skills' + sep)) {
        if (file.endsWith(sep + 'index.ts'))
          await bundleClient(input, output.replace(/\.ts$/, '.js'));
        continue;
      }
      mkdirSync(dirname(output), { recursive: true });
      stageTypeScript(input, output);
    } else if (
      main &&
      (clientAssets.has(extname(file)) || file.endsWith('SKILL.md') || file.endsWith('AGENTS.md'))
    ) {
      mkdirSync(dirname(output), { recursive: true });
      if (file.endsWith('.wxss')) writeFileSync(output, bundleWxss(input));
      else copyFileSync(input, output);
    }
  }
}

if (gitBuild) {
  // Makers discovers functions at the Git project root. Only public/ is served statically.
  const functions = 'cloud-functions';
  const marker = join(functions, '.little-days-generated');
  if (existsSync(functions) && !existsSync(marker)) {
    throw new Error('拒绝覆盖非构建生成的 cloud-functions 目录');
  }
  rmSync(functions, { recursive: true, force: true });
  cpSync(join(makers, functions), functions, { recursive: true });
  writeFileSync(marker, '');
  mkdirSync(join(makers, 'public'), { recursive: true });
  writeFileSync(join(makers, 'public/robots.txt'), 'User-agent: *\nDisallow: /\n');
}
copyFileSync('edgeone.json', join(makers, 'edgeone.json'));
