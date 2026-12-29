import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/worker.ts';
import { kit, readyEnv } from './kit.ts';

test('TC-96 公開版の入口: 使用量が95%を超えると全体を止め、管理画面だけは開けたままにする', async () => {
  const k = await kit(), kv = { put: async () => {}, get: async () => null, delete: async () => {} }, env = { DB: k.deps().db, FILES: kv, ...readyEnv } as any, ctx = { waitUntil: () => {} } as any;
  k.e.db.prepare('INSERT INTO usage (day,read,written) VALUES (?,?,0)').run(new Date().toISOString().slice(0, 10), 4_400_000);
  const go = async (p: string) => (await worker.fetch!(new Request('https://app.test' + p) as any, env, ctx)).status; assert.equal(await go('/'), 503); assert.equal(await go('/login'), 503); assert.equal(await go('/admin'), 303);
});
