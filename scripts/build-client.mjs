import { build } from 'esbuild';
await build({ entryPoints: ['src/client/main.ts'], bundle: true, format: 'esm', target: 'es2022', minify: true, outfile: 'public/app.js', legalComments: 'none' });
