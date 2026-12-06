/**
 * Mode demo : le serveur complet demarre en DEMO=1, avec des variables sensibles et MOCK=0 dans
 * l'environnement, et aucune route ne doit atteindre fetch, http(s) ou child_process.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

// Avant tout import du serveur : config.js lit l'environnement a son chargement.
Object.assign(process.env, {
  DEMO: '1',
  MOCK: '0',
  PORT: '0',
  AZDO_ORG: 'vraie-org',
  AZDO_PROJECT: 'Vrai Projet',
  AZDO_PAT: 'pat-a-ne-jamais-lire',
  SNYK_TOKEN: 'token-a-ne-jamais-lire',
  SNYK_CLIENT_SECRET: 'secret',
  SNYK_COLLECT_SECRET: 'secret',
  TEAMS_WEBHOOK_URL: 'https://teams.example.com/hook',
  BRANDS_FILE: 'config/inexistant.json',
});
// fetch d'origine, garde avant le verrouillage pour interroger le serveur de test.
const realFetch = globalThis.fetch;

const { config } = await import('./config.js');
const { blockedCalls, DemoBlockedError } = await import('./demo.js');
const { server } = (await import('./index.js')) as { server: Server };

let base = '';
before(async () => {
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

async function call(method: string, path: string, body?: unknown) {
  const res = await realFetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* corps non JSON (image, texte) */
  }
  return { status: res.status, json };
}

describe('mode demo', () => {
  it('implique le mock et ignore les variables sensibles', () => {
    assert.equal(config.demo, true);
    assert.equal(config.mock, true);
    assert.deepEqual(config.azure, { org: '', project: '', pat: '' });
    assert.match(config.configFile, /brands\.example\.json$/);
    for (const name of ['AZDO_ORG', 'AZDO_PAT', 'SNYK_TOKEN', 'SNYK_CLIENT_SECRET', 'SNYK_COLLECT_SECRET', 'TEAMS_WEBHOOK_URL', 'BRANDS_FILE']) {
      assert.equal(process.env[name], undefined, name);
    }
  });

  it('parcourt toute l\'API sans aucun appel externe', async () => {
    const status = await call('GET', '/api/status');
    assert.equal(status.json.demo, true);
    assert.equal(status.json.browser.exists, false);

    const brand = config.brands[0];
    await call('GET', '/api/catalog?refresh=1');
    await call('POST', '/api/ping', { url: brand.url });
    const pingAll = await call('POST', '/api/ping-all', { target: 'preprod' });
    assert.ok(pingAll.json.results.every((r: { ok: boolean }) => r.ok));
    await call('POST', '/api/ping-all', { target: 'prod' });

    const open = await call('POST', '/api/open-private', { urls: [brand.url] });
    assert.equal(open.json.ok, false);
    assert.match(open.json.reason, /démo/);

    await call('GET', '/api/config/overview?refresh=1');
    await call('GET', '/api/config/release-options?env=Dev');

    await call('GET', '/api/health/targets');
    await call('POST', '/api/health/check', {});
    await call('GET', `/api/health/logs?env=dev&brand=${brand.key}`);
    await call('GET', '/api/health/servers?refresh=1');

    const overview = await call('GET', '/api/tnr/overview?refresh=1');
    const card = overview.json.pipelines.find((p: any) => p.last);
    const runId = card.last.id;
    await call('GET', `/api/tnr/runs/${runId}/failures`);
    await call('GET', `/api/tnr/runs/${runId}/screenshots`);
    await call('POST', `/api/tnr/pipelines/${card.label}/run`, { confirm: card.label });

    for (const path of ['status', 'scope', 'summary', 'issues', 'top', 'trend', 'events', 'alerts', 'masks']) await call('GET', `/api/snyk/${path}`);
    await call('POST', '/api/snyk/refresh', {});
    await call('POST', '/api/snyk/alerts/test', {});
    assert.equal((await call('POST', '/api/snyk/collect', {})).status, 404);

    const run = await call('POST', '/api/deploy', { version: '0.0.0-inexistante' });
    assert.ok(run.status < 500);
    await call('POST', '/api/deploy/abort', {});

    assert.deepEqual(blockedCalls(), []);
  });

  it('refuse fetch, http et child_process, y compris via un import nomme', async () => {
    await assert.rejects(globalThis.fetch('https://example.com/'), DemoBlockedError);
    const https = await import('node:https');
    assert.throws(() => https.request('https://example.com/'), DemoBlockedError);
    const { execFile, spawn } = await import('node:child_process');
    assert.throws(() => execFile('az', ['account', 'show']), DemoBlockedError);
    assert.throws(() => spawn('ls'), DemoBlockedError);
    assert.ok(blockedCalls().length >= 4);
  });
});
