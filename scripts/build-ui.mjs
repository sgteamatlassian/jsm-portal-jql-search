// Builds the Custom UI dashboard (static/dashboard) into static/dashboard/build.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const out = 'static/dashboard/build';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync('static/dashboard/public', out, { recursive: true });
await build({
  entryPoints: ['static/dashboard/src/index.jsx'],
  bundle: true,
  minify: true,
  jsx: 'automatic',
  format: 'iife',
  target: 'es2020',
  outfile: `${out}/main.js`,
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
});
