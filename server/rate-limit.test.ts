/** Limites de debit : serveur Express ephemere sur un port local, aucun appel externe. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createLimiters, trustProxySetting } from './rate-limit.js';

async function withApp(fn: (base: string) => Promise<void>) {
  const app = express();
  const limiters = createLimiters({ all: 5, actions: 2 });
  app.use(limiters.all);
  app.use('/api', limiters.actions);
  app.get('/api/x', (_req, res) => res.json({ ok: true }));
  app.post('/api/x', (_req, res) => res.json({ ok: true }));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

describe('rate-limit', () => {
  it('limite les actions plus tot que les lectures, avec un message en francais', async () => {
    await withApp(async (base) => {
      const post = () => fetch(`${base}/api/x`, { method: 'POST' });
      assert.equal((await post()).status, 200);
      assert.equal((await post()).status, 200);
      const third = await post();
      assert.equal(third.status, 429);
      assert.match(((await third.json()) as { error: string }).error, /Trop de actions/);
      assert.ok(third.headers.get('ratelimit'), 'en-tetes RateLimit standard');
      // 3 requetes deja comptees sur la limite globale (5) : encore 2 lectures, puis 429.
      assert.equal((await fetch(`${base}/api/x`)).status, 200);
      assert.equal((await fetch(`${base}/api/x`)).status, 200);
      assert.equal((await fetch(`${base}/api/x`)).status, 429);
    });
  });

  it('TRUST_PROXY : nombre de proxys, sinon desactive', () => {
    assert.equal(trustProxySetting('1'), 1);
    assert.equal(trustProxySetting(''), false);
    assert.equal(trustProxySetting(undefined), false);
    assert.equal(trustProxySetting('oui'), false);
  });
});
