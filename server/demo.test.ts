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
const { sessionMiddleware, sessionState, sessionCount } = await import('./session.js');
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

/** Attend une condition (taches simulees : redemarrage, livraison). */
async function until(check: () => Promise<boolean>, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('delai depasse');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Un visiteur : garde le cookie de session que le serveur lui donne. */
function visitor() {
  let cookie = '';
  return async function call(method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = body === undefined ? {} : { 'Content-Type': 'application/json' };
    if (cookie) headers.Cookie = cookie;
    const res = await realFetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* corps non JSON (image, texte) */
    }
    return { status: res.status, json, cookie };
  };
}
const call = visitor();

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

  it('pose les en-tetes de securite, sans cookie Secure en HTTP', async () => {
    const plain = await realFetch(`${base}/api/status`);
    assert.match(plain.headers.get('content-security-policy') ?? '', /default-src 'self'.*frame-ancestors 'none'/);
    assert.equal(plain.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(plain.headers.get('x-frame-options'), 'DENY');
    assert.equal(plain.headers.get('x-powered-by'), null);
    assert.doesNotMatch(plain.headers.get('set-cookie') ?? '', /Secure/);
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
    assert.equal(open.status, 200);
    assert.equal(open.json.ok, false);
    assert.match(open.json.reason, /^Démo/);

    const overviewCfg = await call('GET', '/api/config/overview?refresh=1');
    assert.equal(overviewCfg.status, 200);
    await call('GET', '/api/config/release-options?env=Dev');
    // Suppression d'un groupe : passe par la sauvegarde et le journal d'audit, simules en demo.
    const legacy = overviewCfg.json.groups.find((g: { name: string; usedBy: unknown[] }) => !g.usedBy.length);
    const plan = await call('POST', '/api/config/plan', { intent: { op: 'deleteGroup', groupId: legacy.id } });
    assert.equal(plan.status, 200, JSON.stringify(plan.json));
    const applied = await call('POST', '/api/config/apply', { plan: plan.json });
    assert.equal(applied.status, 200, JSON.stringify(applied.json));

    await call('GET', '/api/health/targets');
    await call('POST', '/api/health/check', {});
    await call('GET', `/api/health/logs?env=dev&brand=${brand.key}`);
    await call('GET', '/api/health/servers?refresh=1');
    const restart = await call('POST', '/api/health/restart', { targets: [{ env: 'dev', brandKey: brand.key }] });
    assert.equal(restart.status, 200, JSON.stringify(restart.json));
    await until(async () => (await call('GET', '/api/health/job')).json.state !== 'running');

    const overview = await call('GET', '/api/tnr/overview?refresh=1');
    const card = overview.json.pipelines.find((p: any) => p.last);
    const runId = card.last.id;
    await call('GET', `/api/tnr/runs/${runId}/failures`);
    await call('GET', `/api/tnr/runs/${runId}/screenshots`);
    await call('POST', `/api/tnr/pipelines/${card.label}/run`, { confirm: card.label });

    // Snyk : base de demo remplie a la premiere lecture, rafraichissement depuis le faux client.
    for (const path of ['status', 'scope', 'summary', 'issues', 'top', 'trend', 'events', 'alerts', 'masks']) {
      const res = await call('GET', `/api/snyk/${path}`);
      assert.equal(res.status, 200, path);
    }
    const snykStatus = await call('GET', '/api/snyk/status');
    assert.equal(snykStatus.json.configured, true);
    const top = await call('GET', '/api/snyk/top');
    assert.ok(top.json.length > 0);
    const prompt = await call('GET', `/api/snyk/prompt?repo=${encodeURIComponent(top.json[0].repo)}`);
    assert.equal(prompt.status, 200);
    const refresh = await call('POST', '/api/snyk/refresh', {});
    assert.equal(refresh.status, 200, JSON.stringify(refresh.json));
    for (const path of ['alerts/test', 'collect', 'webhook']) {
      const res = await call('POST', `/api/snyk/${path}`, {});
      assert.equal(res.status, 403, path);
      assert.match(res.json.error, /^Démo/);
    }

    // Livraison complete : declenchement, suivi et health check simules, etat en memoire.
    const catalog = await call('GET', '/api/catalog');
    const run = await call('POST', '/api/deploy', { version: catalog.json.defaultVersion, brandKeys: [brand.key] });
    assert.equal(run.status, 200, JSON.stringify(run.json));
    await until(async () => (await call('GET', '/api/run')).json.state === 'finished');

    assert.deepEqual(blockedCalls(), []);
  });

  it('deroule tout le parcours Configuration en memoire', async () => {
    const call = visitor();
    const plan = async (intent: unknown) => {
      const res = await call('POST', '/api/config/plan', { intent });
      assert.equal(res.status, 200, JSON.stringify(res.json));
      const applied = await call('POST', '/api/config/apply', { plan: res.json });
      assert.equal(applied.status, 200, JSON.stringify(applied.json));
    };
    const key = 'clientServerAppConfig.apiBaseUrl';
    const cell = async (k: string, env: string, brand = 'brand-1') =>
      (await call('GET', `/api/config/key?name=${encodeURIComponent(k)}`)).json.rows.find((r: any) => r.brandKey === brand).cells[env];

    // Modification d'une valeur depuis la matrice.
    const dev = await cell(key, 'Dev');
    await plan({ op: 'set', groupId: dev.groupId, variableName: dev.variableName, value: 'https://api-dev2.example.com' });
    assert.equal((await cell(key, 'Dev')).value, 'https://api-dev2.example.com');

    // Ajout d'une cle specifique a deux marques, duplication vers Recette, puis suppression.
    const added = 'clientServerAppConfig.demo.flag';
    await plan({ op: 'add', key: added, scope: 'brand', brandKeys: ['brand-1', 'brand-2'], values: { Dev: 'true' } });
    assert.equal((await cell(added, 'Dev', 'brand-2')).value, 'true');
    const source = await cell(added, 'Dev');
    await plan({ op: 'copy', items: [{ env: 'Recette', brandKey: 'brand-1', key: added, value: source.value }] });
    assert.equal((await cell(added, 'Recette')).value, 'true');
    await plan({ op: 'delete', key: added, scope: 'brand', brandKeys: ['brand-1', 'brand-2'], envs: ['Dev', 'Recette'] });
    assert.notEqual((await cell(added, 'Dev')).state, 'present');

    // Edition directe d'un groupe.
    const group = (await call('GET', '/api/config/group?id=500')).json;
    await plan({ op: 'editGroup', groupId: group.id, add: { 'demo.note': 'ok' } });
    assert.ok((await call('GET', '/api/config/group?id=500&refresh=1')).json.variables.some((v: any) => v.name === 'demo.note'));

    // Decoupage de la librairie Production en groupes Global + un par marque.
    const split = await call('GET', '/api/config/split?env=Production');
    assert.equal(split.json.done, false);
    const applied = await call('POST', '/api/config/split', { env: 'Production' });
    assert.equal(applied.status, 200, JSON.stringify(applied.json));
    assert.equal((await call('GET', '/api/config/split?env=Production')).json.done, true);

    assert.deepEqual(blockedCalls(), []);
  });

  it('isole l\'etat de chaque visiteur et repart a neuf au reset', async () => {
    const a = visitor();
    const b = visitor();
    const groupCount = async (call: ReturnType<typeof visitor>) => (await call('GET', '/api/config/overview?refresh=1')).json.groups.length;
    const first = await a('GET', '/api/status');
    assert.match(first.cookie, /^cockpit_sid=[0-9a-f-]{36}$/);
    const initial = await groupCount(a);
    assert.equal(await groupCount(b), initial);

    // A supprime un groupe de librairie : B ne voit rien.
    const overview = await a('GET', '/api/config/overview');
    const legacy = overview.json.groups.find((g: { usedBy: unknown[] }) => !g.usedBy.length);
    const plan = await a('POST', '/api/config/plan', { intent: { op: 'deleteGroup', groupId: legacy.id } });
    assert.equal((await a('POST', '/api/config/apply', { plan: plan.json })).status, 200);
    assert.equal(await groupCount(a), initial - 1);
    assert.equal(await groupCount(b), initial);

    // A lance une livraison et une relance TNR : B reste au repos.
    const catalog = await a('GET', '/api/catalog');
    await a('POST', '/api/deploy', { version: catalog.json.defaultVersion, brandKeys: [config.brands[0].key] });
    assert.equal((await a('GET', '/api/run')).json.state, 'running');
    assert.equal((await b('GET', '/api/run')).json.state, 'idle');
    await a('POST', '/api/deploy/abort', {});
    const tnr = await a('GET', '/api/tnr/overview');
    const label = tnr.json.pipelines[0].label;
    assert.equal((await a('POST', `/api/tnr/pipelines/${label}/run`, { confirm: label })).status, 200);
    const running = async (call: ReturnType<typeof visitor>) => !!(await call('GET', '/api/tnr/overview?refresh=1')).json.pipelines[0].running;
    assert.equal(await running(a), true);
    assert.equal(await running(b), false);

    // Reset : nouveau cookie, etat neuf.
    const reset = await a('POST', '/api/demo/reset', {});
    assert.equal(reset.status, 200);
    assert.notEqual(reset.cookie, first.cookie);
    assert.equal(await groupCount(a), initial);
    assert.equal((await a('GET', '/api/run')).json.state, 'idle');
    assert.deepEqual(blockedCalls(), []);
  });

  it('refuse fetch, http, child_process et les ecritures disque, y compris via un import nomme', async () => {
    await assert.rejects(globalThis.fetch('https://example.com/'), DemoBlockedError);
    const https = await import('node:https');
    assert.throws(() => https.request('https://example.com/'), DemoBlockedError);
    const { execFile, spawn } = await import('node:child_process');
    assert.throws(() => execFile('az', ['account', 'show']), DemoBlockedError);
    assert.throws(() => spawn('ls'), DemoBlockedError);
    const fs = await import('node:fs');
    assert.throws(() => fs.writeFileSync('demo-interdit.txt', 'x'), DemoBlockedError);
    await assert.rejects(fs.promises.mkdir('demo-interdit'), DemoBlockedError);
    assert.ok(blockedCalls().length >= 6);
  });

  // En dernier : le plafond de 2 sessions evince aussi celles des visiteurs des tests precedents.
  it('expire les sessions inactives et plafonne leur nombre', () => {
    let t = 1_000_000;
    const middleware = sessionMiddleware({ idleMs: 1000, maxSessions: 2, now: () => t });
    const counter = sessionState(() => ({ n: 0 }));
    /** Une requete : renvoie le compteur de la session et le cookie pose (ou celui envoye). */
    const hit = (cookie = '') => {
      let set = '';
      let n = -1;
      const res = { append: (_: string, value: string) => (set = value.split(';')[0]!) };
      middleware({ headers: { cookie }, secure: false } as any, res as any, () => (n = ++counter().n));
      return { cookie: set || cookie, n };
    };
    const a = hit();
    assert.equal(hit(a.cookie).n, 2, 'meme session : meme etat');
    const b = hit();
    assert.equal(b.n, 1, 'nouvelle session : etat neuf');
    hit(a.cookie); // a redevient la plus recente
    hit(); // 3e session : b, la plus ancienne, est evincee
    assert.equal(hit(b.cookie).n, 1, 'b evincee : repart a neuf');
    assert.ok(sessionCount() <= 2);
    const e = hit();
    assert.equal(hit(e.cookie).n, 2);
    t += 5000; // au-dela de idleMs
    const again = hit(e.cookie);
    assert.equal(again.n, 1, 'e expiree : repart a neuf');
    assert.equal(again.cookie, e.cookie, 'meme identifiant : les requetes paralleles restent ensemble');
    assert.equal(hit('cockpit_sid=pas-un-uuid').n, 1, 'cookie invalide : nouvelle session');
  });
});
