/**
 * Tests du client Snyk. Aucun appel reseau : `fetch` est remplace par un faux qui
 * rejoue des reponses scriptees et enregistre les requetes recues.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OAuthClientCredentials } from './auth.ts';
import { SnykClient, retryAfterMs, snykConfigFromEnv, snykConfigProblem, type FetchLike } from './client.ts';
import { SnykError } from './errors.ts';

const ORG = '00000000-0000-4000-8000-000000000001';
const TOKEN = 'test-token-ne-doit-jamais-fuiter';
const GROUP = '00000000-0000-4000-8000-000000000010';
const CLIENT_ID = 'client-id-de-test';
const SECRET = 'secret-oauth-ne-doit-jamais-fuiter';

type Step = Response | Error | ((url: string, init: RequestInit) => Response | Promise<Response>);

interface FakeFetch {
  fetch: FetchLike;
  calls: { url: string; init: RequestInit }[];
}

function fakeFetch(steps: Step[]): FakeFetch {
  const calls: FakeFetch['calls'] = [];
  const queue = [...steps];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init });
      const step = queue.shift();
      if (!step) throw new Error(`Appel inattendu : ${url}`);
      if (step instanceof Error) throw step;
      if (typeof step === 'function') return step(url, init);
      return step;
    },
  };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/vnd.api+json', ...headers },
  });
}

function page(ids: string[], next?: string): Response {
  return json({
    jsonapi: { version: '1.0' },
    data: ids.map((id) => ({ id, type: 'project', attributes: { name: id } })),
    links: next ? { next } : {},
  });
}

function client(f: FakeFetch, extra: Partial<ConstructorParameters<typeof SnykClient>[0]> = {}) {
  const sleeps: number[] = [];
  const c = new SnykClient({
    token: TOKEN,
    orgId: ORG,
    fetch: f.fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 0.5,
    ...extra,
  });
  return { c, sleeps };
}

function header(init: RequestInit, name: string): string | null {
  return new Headers(init.headers).get(name);
}

describe('configuration', () => {
  it('lit SNYK_TOKEN et SNYK_ORG_ID', () => {
    assert.deepEqual(snykConfigFromEnv({ SNYK_TOKEN: ' abc ', SNYK_ORG_ID: ORG }), {
      credentials: { mode: 'token', token: 'abc' },
      groupId: null,
      orgId: ORG,
    });
  });

  it('OAuth et groupe prioritaires sur SNYK_TOKEN et SNYK_ORG_ID', () => {
    const env = { SNYK_TOKEN: TOKEN, SNYK_ORG_ID: ORG, SNYK_CLIENT_ID: ` ${CLIENT_ID} `, SNYK_CLIENT_SECRET: SECRET, SNYK_GROUP_ID: GROUP };
    assert.deepEqual(snykConfigFromEnv(env), {
      credentials: { mode: 'oauth', clientId: CLIENT_ID, clientSecret: SECRET },
      groupId: GROUP,
      orgId: null,
    });
  });

  it('OAuth incomplet ou sans perimetre : variables nommees, aucune valeur exposee', () => {
    const problem = snykConfigProblem({ SNYK_CLIENT_ID: CLIENT_ID });
    assert.match(problem ?? '', /SNYK_CLIENT_SECRET/);
    assert.match(problem ?? '', /SNYK_GROUP_ID/);
    assert.ok(!problem?.includes(CLIENT_ID));
    assert.equal(snykConfigProblem({ SNYK_CLIENT_ID: CLIENT_ID, SNYK_CLIENT_SECRET: SECRET, SNYK_GROUP_ID: GROUP }), null);
    assert.match(snykConfigProblem({ SNYK_CLIENT_ID: CLIENT_ID, SNYK_CLIENT_SECRET: SECRET, SNYK_GROUP_ID: 'ACME' }) ?? '', /UUID du groupe/);
  });

  it('liste les variables manquantes sans exposer de valeur', () => {
    assert.throws(
      () => snykConfigFromEnv({ SNYK_TOKEN: TOKEN }),
      (e: unknown) => e instanceof SnykError && e.kind === 'config' && /SNYK_ORG_ID/.test(e.message) && !e.message.includes(TOKEN),
    );
  });

  it('refuse le slug a la place de l\'UUID', () => {
    assert.throws(() => snykConfigFromEnv({ SNYK_TOKEN: TOKEN, SNYK_ORG_ID: 'front' }), /UUID/);
  });

  it('refuse une taille de page non acceptee par Snyk', () => {
    assert.throws(() => new SnykClient({ token: TOKEN, orgId: ORG, pageSize: 25 }), /multiple de 10/);
  });

  it('ne montre pas le token dans JSON.stringify ni dans inspect', async () => {
    const { c } = client(fakeFetch([]));
    assert.ok(!JSON.stringify(c).includes(TOKEN));
    const { inspect } = await import('node:util');
    assert.ok(!inspect(c, { showHidden: true, depth: 5 }).includes(TOKEN));
  });
});

describe('requetes', () => {
  it('appelle la region EU avec version, limit, filtres et en-tetes attendus', async () => {
    const f = fakeFetch([page([])]);
    const { c } = client(f);
    await c.listIssues({ status: 'open', severities: ['critical', 'high'], projectId: 'p1' });
    const call = f.calls[0];
    assert.ok(call);
    const url = new URL(call.url);
    assert.equal(url.origin, 'https://api.eu.snyk.io');
    assert.equal(url.pathname, `/rest/orgs/${ORG}/issues`);
    assert.equal(url.searchParams.get('version'), '2024-10-15');
    assert.equal(url.searchParams.get('limit'), '100');
    assert.equal(url.searchParams.get('status'), 'open');
    assert.equal(url.searchParams.get('effective_severity_level'), 'critical,high');
    assert.equal(url.searchParams.get('scan_item.id'), 'p1');
    assert.equal(url.searchParams.get('scan_item.type'), 'project');
    assert.ok(!url.searchParams.has('type'), 'pas de parametre vide');
    assert.equal(header(call.init, 'authorization'), `token ${TOKEN}`);
    assert.equal(call.init.method, 'GET');
  });

  it('encode les valeurs en %20 / %2F (pas de "+") et garde les virgules des listes', async () => {
    const f = fakeFetch([page([])]);
    await client(f).c.listProjects({ names: ['Brand Sites/Web.Cockpit', 'Brand Sites/Web.App'], types: ['sast', 'npm'] });
    const raw = f.calls[0]!.url;
    assert.ok(raw.includes('names=Brand%20Sites%2FWeb.Cockpit,Brand%20Sites%2FWeb.App'), raw);
    assert.ok(raw.includes('types=sast,npm'), raw);
    assert.ok(!raw.includes('+'), raw);
  });

  it('demande les compteurs d\'issues des projets si besoin', async () => {
    const f = fakeFetch([page([])]);
    await client(f).c.listProjects({ latestIssueCounts: true });
    assert.equal(new URL(f.calls[0]!.url).searchParams.get('meta.latest_issue_counts'), 'true');
  });
});

describe('pagination', () => {
  it('suit links.next (relatif) jusqu\'a la derniere page', async () => {
    const f = fakeFetch([
      page(['a', 'b'], `/rest/orgs/${ORG}/projects?version=2024-10-15&limit=100&starting_after=c2`),
      page(['c'], `/rest/orgs/${ORG}/projects?version=2024-10-15&limit=100&starting_after=c3`),
      page(['d']),
    ]);
    const projects = await client(f).c.listProjects();
    assert.deepEqual(projects.map((p) => p.id), ['a', 'b', 'c', 'd']);
    assert.equal(f.calls.length, 3);
    assert.equal(new URL(f.calls[1]!.url).searchParams.get('starting_after'), 'c2');
    assert.equal(new URL(f.calls[2]!.url).origin, 'https://api.eu.snyk.io');
    assert.ok(f.calls.every((call) => header(call.init, 'authorization') === `token ${TOKEN}`));
  });

  it('remet le parametre version s\'il manque dans links.next', async () => {
    const f = fakeFetch([page(['a'], `/rest/orgs/${ORG}/projects?starting_after=x`), page(['b'])]);
    await client(f).c.listProjects();
    assert.equal(new URL(f.calls[1]!.url).searchParams.get('version'), '2024-10-15');
  });

  it('refuse un lien next vers un autre hote (le token ne part pas ailleurs)', async () => {
    const f = fakeFetch([page(['a'], 'https://evil.example.com/rest/orgs/x/projects')]);
    await assert.rejects(client(f).c.listProjects(), (e: unknown) => e instanceof SnykError && e.kind === 'invalid_response');
    assert.equal(f.calls.length, 1);
  });

  it('detecte une pagination en boucle', async () => {
    const loop = `/rest/orgs/${ORG}/projects?version=2024-10-15&starting_after=same`;
    const f = fakeFetch([page(['a'], loop), page(['b'], loop)]);
    await assert.rejects(client(f).c.listProjects(), /boucle/);
  });

  it('s\'arrete au nombre max de pages', async () => {
    const f = fakeFetch([page(['a'], '/rest/x?starting_after=1'), page(['b'], '/rest/x?starting_after=2'), page(['c'])]);
    await assert.rejects(client(f, { maxPages: 2 }).c.listProjects(), /2 pages/);
  });

  it('refuse une reponse sans data[]', async () => {
    const f = fakeFetch([json({ hello: 'world' })]);
    await assert.rejects(client(f).c.listProjects(), (e: unknown) => e instanceof SnykError && e.kind === 'invalid_response');
  });
});

describe('retry', () => {
  it('attend Retry-After sur 429 puis reessaie', async () => {
    const f = fakeFetch([json({ errors: [{ status: '429' }] }, 429, { 'retry-after': '3' }), page(['a'])]);
    const { c, sleeps } = client(f);
    assert.equal((await c.listProjects()).length, 1);
    assert.deepEqual(sleeps, [3000]);
  });

  it('utilise x-ratelimit-reset quand Retry-After manque', async () => {
    const f = fakeFetch([json({}, 429, { 'x-ratelimit-reset': '2' }), page(['a'])]);
    const { c, sleeps } = client(f);
    await c.listProjects();
    assert.deepEqual(sleeps, [2000]);
  });

  it('backoff exponentiel sur 5xx, puis succes', async () => {
    const f = fakeFetch([json({}, 502), json({}, 503), json({}, 500), page(['a'])]);
    const { c, sleeps } = client(f, { backoffBaseMs: 100 });
    await c.listProjects();
    // random = 0.5 -> 75 % de base * 2^(n-1)
    assert.deepEqual(sleeps, [75, 150, 300]);
  });

  it('plafonne l\'attente', async () => {
    const f = fakeFetch([json({}, 500), json({}, 500), page(['a'])]);
    const { c, sleeps } = client(f, { backoffBaseMs: 1000, maxBackoffMs: 1000 });
    await c.listProjects();
    assert.deepEqual(sleeps, [750, 750]);
  });

  it('abandonne apres maxRetries et le dit', async () => {
    const f = fakeFetch([json({}, 503), json({}, 503), json({}, 503)]);
    const { c, sleeps } = client(f, { maxRetries: 2 });
    await assert.rejects(c.listProjects(), (e: unknown) => {
      assert.ok(e instanceof SnykError);
      assert.equal(e.kind, 'server');
      assert.equal(e.status, 503);
      assert.equal(e.attempts, 3);
      assert.match(e.message, /3 essais/);
      return true;
    });
    assert.equal(sleeps.length, 2);
  });

  it('reessaie sur une coupure reseau', async () => {
    const f = fakeFetch([new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }), page(['a'])]);
    assert.equal((await client(f).c.listProjects()).length, 1);
  });

  it('classe un depassement de delai en timeout', async () => {
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    const f = fakeFetch([timeout, timeout]);
    await assert.rejects(client(f, { maxRetries: 1 }).c.listProjects(), (e: unknown) => e instanceof SnykError && e.kind === 'timeout');
  });

  it('applique un vrai timeout par tentative', async () => {
    const hang: Step = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    const f = fakeFetch([hang]);
    // Le minuteur d'AbortSignal.timeout() ne retient pas la boucle d'evenements (unref) :
    // sans ce minuteur temoin, le processus de test se terminerait avant l'abandon.
    const keepAlive = setTimeout(() => {}, 5_000);
    try {
      await assert.rejects(client(f, { timeoutMs: 20, maxRetries: 0 }).c.listProjects(), (e: unknown) => e instanceof SnykError && e.kind === 'timeout');
    } finally {
      clearTimeout(keepAlive);
    }
  });
});

describe('erreurs non retryables', () => {
  const cases: [number, string][] = [
    [401, 'auth'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [400, 'bad_request'],
  ];
  for (const [status, kind] of cases) {
    it(`${status} -> ${kind}, sans nouvel essai`, async () => {
      const f = fakeFetch([json({ errors: [{ status: String(status), title: 'Titre', detail: 'Detail API' }] }, status)]);
      const { c, sleeps } = client(f);
      await assert.rejects(c.listProjects(), (e: unknown) => {
        assert.ok(e instanceof SnykError);
        assert.equal(e.kind, kind);
        assert.equal(e.status, status);
        assert.equal(e.apiErrors[0]?.detail, 'Detail API');
        assert.match(e.message, /Detail API/);
        assert.ok(!e.message.includes(TOKEN));
        assert.ok(!JSON.stringify(e).includes(TOKEN));
        return true;
      });
      assert.equal(f.calls.length, 1);
      assert.equal(sleeps.length, 0);
    });
  }

  it('401 suggere expiration ou mauvaise region', async () => {
    const f = fakeFetch([json({}, 401)]);
    await assert.rejects(client(f).c.listProjects(), /expire.*region/);
  });
});

describe('retryAfterMs', () => {
  it('accepte une date HTTP', () => {
    const now = Date.parse('2026-11-27T10:00:00Z');
    assert.equal(retryAfterMs(new Headers({ 'retry-after': 'Fri, 27 Nov 2026 10:00:05 GMT' }), now), 5000);
  });

  it('renvoie null sans indication', () => {
    assert.equal(retryAfterMs(new Headers()), null);
  });
});

describe('plafond des attentes 429', () => {
  it('Retry-After demesure ou timestamp : plafonne a maxBackoffMs', async () => {
    const f = fakeFetch([json({}, 429, { 'retry-after': '600' }), json({}, 429, { 'x-ratelimit-reset': '1795790000' }), page(['a'])]);
    const { c, sleeps } = client(f, { maxBackoffMs: 30_000 });
    await c.listProjects();
    assert.deepEqual(sleeps, [30_000, 30_000]);
  });
});

describe('OAuth (service account client credentials)', () => {
  const tokenResponse = (token: string, expiresIn = 3599) => json({ access_token: token, expires_in: expiresIn, token_type: 'bearer', scope: '' });

  function oauthClient(f: FakeFetch, now: () => number = () => 0) {
    const auth = new OAuthClientCredentials({ clientId: CLIENT_ID, clientSecret: SECRET, baseUrl: 'https://api.eu.snyk.io', fetch: f.fetch, now });
    return new SnykClient({ auth, groupId: GROUP, fetch: f.fetch, sleep: async () => {}, random: () => 0.5 });
  }

  it('echange le secret contre un jeton bearer, reutilise tant qu\'il est valable', async () => {
    let clock = 0;
    const f = fakeFetch([tokenResponse('jeton-1'), page(['a']), page(['b']), tokenResponse('jeton-2'), page(['c'])]);
    const c = oauthClient(f, () => clock);
    await c.listProjects({}, ORG);
    clock = 50 * 60_000; // 50 min : encore valable (renouvele 5 min avant l'expiration)
    await c.listProjects({}, ORG);
    clock = 56 * 60_000;
    await c.listProjects({}, ORG);
    const [token, first, second, renew, third] = f.calls;
    assert.equal(token?.url, 'https://api.eu.snyk.io/oauth2/token');
    assert.equal(token?.init.method, 'POST');
    assert.equal(header(token!.init, 'content-type'), 'application/x-www-form-urlencoded');
    const body = new URLSearchParams(String(token?.init.body));
    assert.deepEqual(Object.fromEntries(body), { grant_type: 'client_credentials', client_id: CLIENT_ID, client_secret: SECRET });
    assert.equal(header(first!.init, 'authorization'), 'bearer jeton-1');
    assert.equal(header(second!.init, 'authorization'), 'bearer jeton-1');
    assert.equal(renew?.url, 'https://api.eu.snyk.io/oauth2/token');
    assert.equal(header(third!.init, 'authorization'), 'bearer jeton-2');
  });

  it('un seul echange pour des appels simultanes', async () => {
    const f = fakeFetch([tokenResponse('jeton'), page(['a']), page(['b'])]);
    const c = oauthClient(f);
    await Promise.all([c.listProjects({}, ORG), c.listIssues({}, ORG)]);
    assert.equal(f.calls.filter((call) => call.url.endsWith('/oauth2/token')).length, 1);
  });

  it('jeton refuse (401) avant expiration : nouveau jeton, une seule fois', async () => {
    const f = fakeFetch([tokenResponse('vieux'), json({ errors: [{ status: '401' }] }, 401), tokenResponse('neuf'), page(['a'])]);
    const c = oauthClient(f);
    const projects = await c.listProjects({}, ORG);
    assert.equal(projects.length, 1);
    assert.equal(header(f.calls[3]!.init, 'authorization'), 'bearer neuf');
  });

  it('identifiants refuses : erreur auth explicite, sans le secret', async () => {
    const f = fakeFetch([json({ error: 'invalid_client', error_description: 'Client authentication failed' }, 401)]);
    const c = oauthClient(f);
    await assert.rejects(c.listProjects({}, ORG), (e: unknown) => {
      assert.ok(e instanceof SnykError);
      assert.equal(e.kind, 'auth');
      assert.match(e.message, /Identifiants OAuth Snyk refuses/);
      assert.ok(!JSON.stringify(e).includes(SECRET) && !e.message.includes(SECRET));
      return true;
    });
    assert.equal(f.calls.length, 1);
  });

  it('ne montre ni le secret ni le jeton dans JSON.stringify ni dans inspect', async () => {
    const f = fakeFetch([tokenResponse('jeton-secret'), page([])]);
    const c = oauthClient(f);
    await c.listProjects({}, ORG);
    const { inspect } = await import('node:util');
    for (const text of [JSON.stringify(c), inspect(c, { showHidden: true, depth: 5 })]) {
      assert.ok(!text.includes(SECRET) && !text.includes('jeton-secret'));
    }
  });

  it('liste les orgs du groupe', async () => {
    const f = fakeFetch([
      tokenResponse('jeton'),
      json({ data: [{ id: ORG, type: 'org', attributes: { name: 'Front', slug: 'front' } }], links: {} }),
    ]);
    const orgs = await oauthClient(f).listOrgs();
    assert.deepEqual(orgs.map((o) => o.attributes.slug), ['front']);
    assert.match(f.calls[1]!.url, new RegExp(`/rest/groups/${GROUP}/orgs\\?version=`));
  });

  it('mode mono-org : garde la seule org configuree', async () => {
    const other = '11111111-2222-3333-4444-555555555555';
    const f = fakeFetch([
      json({ data: [{ id: other, type: 'org', attributes: { name: 'Autre', slug: 'autre' } }, { id: ORG, type: 'org', attributes: { name: 'Front', slug: 'front' } }] }),
    ]);
    const { c } = client(f);
    assert.deepEqual((await c.listOrgs()).map((o) => o.id), [ORG]);
  });
});
