import { build } from 'esbuild';
import { mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import path from 'node:path';

const cwd = fileURLToPath(new URL('../', import.meta.url));
// Wherever npm placed React for this package (nested or hoisted), not a fixed path.
const resolvePackageDir = (name) => path.dirname(createRequire(`${cwd}package.json`).resolve(`${name}/package.json`));
rmSync(`${cwd}/dist`, { recursive: true, force: true });
mkdirSync(`${cwd}/dist`, { recursive: true });
await build({
  absWorkingDir: cwd,
  entryPoints: ['src/index.ts', 'src/browser.tsx'],
  outdir: 'dist',
  bundle: true,
  external: ['react', 'react-dom', 'react-dom/*', 'react/jsx-runtime'],
  format: 'esm',
  target: 'es2022',
  jsx: 'automatic',
});
// The global browser adapter mounts its own React root inside the legacy host.
// Linked Radix packages may resolve peer React from Local Studio's separate
// install, so every React entrypoint must use this package's one runtime copy.
await build({
  absWorkingDir: cwd,
  entryPoints: ['src/browser.tsx'],
  outfile: 'dist/browser.global.js',
  bundle: true,
  format: 'iife',
  globalName: 'AgentSamNav',
  target: 'es2022',
  jsx: 'automatic',
  alias: {
    react: resolvePackageDir('react'),
    'react-dom': resolvePackageDir('react-dom'),
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  minify: true,
});
execFileSync('tsc', ['-p', 'tsconfig.build.json'], { cwd, stdio: 'inherit' });
copyFileSync(`${cwd}/src/shell.css`, `${cwd}/dist/theme.css`);
copyFileSync(`${cwd}/src/theme.css`, `${cwd}/dist/legacy.css`);
copyFileSync(`${cwd}/src/shell.css`, `${cwd}/dist/shell.css`);
