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

// Bundle entries independently so independent WeChat packages never need a main-package chunk.
for (const directory of ['miniprogram', 'cloud-functions/api', 'db/migrations']) {
  const root = join('src', directory);
  const client = directory === 'miniprogram';
  if (client && gitBuild) continue;
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    const input = join(root, file);
    const output = join(
      client ? 'dist' : makers,
      directory === 'db/migrations' ? root : directory,
      file,
    );
    if (file.endsWith('.test.ts') || file.endsWith('.d.ts') || file === 'tsconfig.json') continue;
    if (file.endsWith('.ts') && directory !== 'db/migrations') {
      await Rolldown.build({
        input,
        platform: client ? 'browser' : 'node',
        transform: { target: client ? 'es2018' : 'node20' },
        output: {
          file: output.replace(/\.ts$/, '.js'),
          format: client ? 'cjs' : 'es',
          codeSplitting: false,
        },
      });
    } else if (
      client
        ? clientAssets.has(extname(file)) || file.endsWith('SKILL.md') || file.endsWith('AGENTS.md')
        : directory === 'db/migrations' && file.endsWith('.sql')
    ) {
      mkdirSync(dirname(output), { recursive: true });
      if (client && file.endsWith('.wxss')) {
        writeFileSync(output, bundleWxss(input));
      } else {
        copyFileSync(input, output);
      }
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
} else {
  for (const file of readdirSync('dist/miniprogram', { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.js')) continue;
    const path = join('dist/miniprogram', file);
    const code = readFileSync(path, 'utf8');
    const replaced = code.replaceAll('LITTLE_DAYS_BUILD_API_BASE', () => apiBaseLiteral);
    if (replaced !== code) {
      writeFileSync(path, replaced);
    }
  }
}
copyFileSync('edgeone.json', join(makers, 'edgeone.json'));
