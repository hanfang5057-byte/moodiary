import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { Rolldown } from 'vite-plus/pack';

process.chdir(join(import.meta.dirname, '..'));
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
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/db/migrations', { recursive: true });

// Bundle entries independently so independent WeChat packages never need a main-package chunk.
for (const directory of ['miniprogram', 'cloud-functions/api', 'db/migrations']) {
  const root = join('src', directory);
  const client = directory === 'miniprogram';
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    const input = join(root, file);
    const output = join('dist', directory, file);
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
      copyFileSync(input, output);
    }
  }
}

copyFileSync('edgeone.json', 'dist/edgeone.json');
