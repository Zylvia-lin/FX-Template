import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build as bundle } from 'esbuild';
import { build as vite } from 'vite';

const {version,author,build} = JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
const uiDirectory = resolve('dist/frontend/web');
await mkdir(uiDirectory, { recursive: true });
await vite({
  root: 'src/frontend/web',
  base: './',
  define: {__APP_RELEASE__:JSON.stringify({version,author:author.name,copyright:build.copyright})},
  build: { outDir: uiDirectory, emptyOutDir: true },
});
await Promise.all([
  bundle({ entryPoints: ['src/frontend/desktop/main.ts'], bundle: true, external: ['electron'], platform: 'node', format: 'esm', outfile: 'dist/frontend/desktop/main.js', sourcemap: true }),
  bundle({ entryPoints: ['src/frontend/desktop/preload.ts'], bundle: true, external: ['electron'], platform: 'node', format: 'cjs', outfile: 'dist/frontend/desktop/preload.cjs', sourcemap: true }),
  bundle({ entryPoints: ['src/backend/main.ts'], bundle: true, external: ['pg-native'], platform: 'node', format: 'cjs', outfile: 'dist/backend/main.cjs', sourcemap: true }),
]);
