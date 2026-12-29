// 公開する成果物に、試作用のデータや開発用の仕組みが混ざっていないかを確かめる。
import { build } from 'esbuild';
import { readdirSync, readFileSync } from 'node:fs';
const r = await build({ entryPoints: ['src/worker.ts'], bundle: true, write: false, metafile: true, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'], conditions: ['workerd', 'import'], jsx: 'automatic', jsxImportSource: 'hono/jsx' });
const bad = Object.keys(r.metafile.inputs).filter((f) => /^(demo|dev|test)\//.test(f)), code = r.outputFiles[0].text + readFileSync('public/app.js', 'utf8') + readFileSync('migrations/0001_init.sql', 'utf8'), words = ['みさき', 'けんじ', '@example.com', 'local-only-secret', '試作用'].filter((w) => code.includes(w));
// 画面の部品は、いまのコードから作り直したものと同じか。ほかのファイルが公開の場所に混ざっていないか
const fresh = await build({ entryPoints: ['src/client/main.ts'], bundle: true, format: 'esm', target: 'es2022', minify: true, write: false, legalComments: 'none' });
if (fresh.outputFiles[0].text !== readFileSync('public/app.js', 'utf8')) words.push('古い public/app.js(npm run build:client で作り直す)');
bad.push(...readdirSync('public', { recursive: true }).filter((f) => !['app.css', 'app.js'].includes(f)).map((f) => 'public/' + f));
if (bad.length || words.length) { console.error('公開版に入ってはいけないものがあります:', [...bad, ...words].join(', ')); process.exit(1); }
console.log(`公開版の中身は問題ありません(${Math.round(r.outputFiles[0].contents.length / 1024)}KB)`);
