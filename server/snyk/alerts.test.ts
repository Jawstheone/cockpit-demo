/** Carte et envoi Teams, file d'alertes. Teams est simule : aucun appel reseau. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AlertNotifier } from './alerts.ts';
import { collect } from './collect.ts';
import { PROJECTS, issue, settings } from './fixtures.ts';
import { SnykStore } from './store.ts';
import { TEAMS_MAX_BYTES, TeamsError, buildAlertCard, buildAlertPayload, postToTeams, safeHost, type AlertIssue } from './teams.ts';
import type { Issue } from './types.ts';

const URL_SECRET = 'https://prod-00.westeurope.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?api-version=2016-06-01&sig=SECRET123';

function alertIssue(i: number, extra: Partial<AlertIssue> = {}): AlertIssue {
  return {
    id: `i${i}`,
    title: `Cross-site Scripting (XSS) ${i}`,
    severity: i % 2 ? 'high' : 'critical',
    projectId: 'p-site',
    url: `https://app.eu.snyk.io/org/front/project/p-site#issue-SNYK-JS-${i}`,
    packageName: 'dompurify',
    packageVersion: '3.4.12',
    file: null,
    line: null,
    exploit: 'Proof of Concept',
    fixable: true,
    cves: ['CVE-2026-0001'],
    ...extra,
  };
}

const projects = [{ id: 'p-site', name: 'Brand Sites/Web.App:site/package.json' }];

type Card = { type: string; attachments: { contentType: string; content: { type: string; version: string; body: { type: string; text?: string }[]; actions?: { url: string }[] } }[] };

describe('carte Teams', () => {
  it('format attendu par les workflows Teams (message + Adaptive Card)', () => {
    const card = buildAlertCard({ issues: [alertIssue(0), alertIssue(1)], projects, dashboardUrl: 'https://pilot.example/#snyk', collectedAt: '2026-11-27T10:00:00Z' }) as unknown as Card;
    assert.equal(card.type, 'message');
    const a = card.attachments[0]!;
    assert.equal(a.contentType, 'application/vnd.microsoft.card.adaptive');
    assert.equal(a.content.type, 'AdaptiveCard');
    assert.match(a.content.body[0]!.text!, /2 nouvelles issues \(1 critique et 1 haute\)/);
    assert.equal(a.content.actions?.[0]?.url, 'https://pilot.example/#snyk');
    const text = JSON.stringify(card);
    assert.ok(text.includes('dompurify@3.4.12'));
    assert.ok(text.includes('Web.App:site/package.json'));
    assert.ok(text.includes('https://app.eu.snyk.io/org/front/project/p-site#issue-SNYK-JS-0'));
  });

  it('au-dela de 10 issues : resume "et N autres"', () => {
    const card = buildAlertCard({ issues: Array.from({ length: 14 }, (_, i) => alertIssue(i)), projects, dashboardUrl: null, collectedAt: '2026-11-27T10:00:00Z' }) as unknown as Card;
    const body = card.attachments[0]!.content.body;
    assert.equal(body.filter((b) => b.type === 'Container').length, 10);
    assert.match(body.at(-1)!.text!, /et 4 autres/);
    assert.equal(card.attachments[0]!.content.actions, undefined, 'pas de bouton sans APP_PUBLIC_URL');
  });

  it('reste sous 28 Ko meme avec des titres enormes', () => {
    const issues = Array.from({ length: 50 }, (_, i) => alertIssue(i, { title: 'X'.repeat(5000) }));
    const payload = buildAlertPayload({ issues, projects, dashboardUrl: null, collectedAt: '2026-11-27T10:00:00Z' });
    assert.ok(Buffer.byteLength(payload) <= TEAMS_MAX_BYTES, `${Buffer.byteLength(payload)} octets`);
    assert.match(payload, /et \d+ autres/);
  });

  it('neutralise la mise en forme venant des titres Snyk', () => {
    const card = JSON.stringify(buildAlertCard({ issues: [alertIssue(0, { title: 'Bad [link](http://evil) *bold*' })], projects, dashboardUrl: null, collectedAt: '2026-11-27T10:00:00Z' }));
    assert.ok(card.includes('Bad \\\\[link\\\\](http://evil) \\\\*bold\\\\*'));
  });
});

describe('postToTeams', () => {
  const ok = () => new Response(null, { status: 202 });

  it('POST JSON, succes sur 202', async () => {
    const calls: RequestInit[] = [];
    const status = await postToTeams(URL_SECRET, '{"type":"message"}', { fetch: async (_u, init) => (calls.push(init), ok()) });
    assert.equal(status, 202);
    assert.equal(calls[0]?.method, 'POST');
    assert.equal(new Headers(calls[0]?.headers).get('content-type'), 'application/json');
  });

  it('reessaie sur 429 / 5xx / reseau', async () => {
    const steps = [new Response('', { status: 429 }), new Error('ECONNRESET')];
    let n = 0;
    const status = await postToTeams(URL_SECRET, '{}', {
      fetch: async () => {
        const step = steps[n++];
        if (!step) return ok();
        if (step instanceof Error) throw step;
        return step;
      },
      sleep: async () => {},
    });
    assert.equal(status, 202);
    assert.equal(n, 3);
  });

  it('400 : pas de nouvel essai ; le message ne contient jamais l\'URL secrete', async () => {
    let n = 0;
    await assert.rejects(
      postToTeams(URL_SECRET, '{}', { fetch: async () => (n++, new Response('Bad payload', { status: 400 })), sleep: async () => {} }),
      (e: unknown) => e instanceof TeamsError && e.status === 400 && !e.message.includes('SECRET123') && e.message.includes('prod-00.westeurope.logic.azure.com'),
    );
    assert.equal(n, 1);
    assert.equal(safeHost(URL_SECRET), 'prod-00.westeurope.logic.azure.com', 'port 443 par defaut omis');
  });

  it('refuse une URL non https', async () => {
    await assert.rejects(postToTeams('http://example.com/hook', '{}'), /https/);
  });
});

async function storeWith(rounds: Issue[][]): Promise<SnykStore> {
  const store = new SnykStore(':memory:');
  for (const issues of rounds) {
    await collect({ client: { listProjects: async () => PROJECTS, listIssues: async () => issues }, store, settings }, 'cli');
  }
  return store;
}

const silent = { log: () => {}, error: () => {} };

describe('AlertNotifier', () => {
  it('envoie une carte pour les nouvelles critiques/hautes runtime, une seule fois', async () => {
    const store = await storeWith([[issue('a', 'p-site')]]);
    const result = await collect(
      { client: { listProjects: async () => PROJECTS, listIssues: async () => [issue('a', 'p-site'), issue('b', 'p-site', { effective_severity_level: 'critical' })] }, store, settings },
      'schedule',
    );
    const posts: string[] = [];
    const notifier = new AlertNotifier({ store, teamsUrl: URL_SECRET, dashboardUrl: null, post: async (_u, p) => (posts.push(p), 202), logger: silent });
    const out = await notifier.handle(result);
    assert.deepEqual(out, { sent: 1, failed: 0, dropped: 0, error: null });
    assert.equal(posts.length, 1);
    assert.ok(posts[0]!.includes('Issue b'));
    assert.deepEqual(await notifier.flush(new Date().toISOString()), { sent: 0, failed: 0, dropped: 0, error: null }, 'rien a renvoyer');
    assert.equal(store.alerts()[0]?.status, 'sent');
    store.close();
  });

  it('echec Teams : retente a la collecte suivante, abandonne apres 3 essais', async () => {
    const store = await storeWith([[], [issue('b', 'p-site', { effective_severity_level: 'critical' })]]);
    store.enqueueAlerts(['b'], null, new Date().toISOString());
    let fail = true;
    const notifier = new AlertNotifier({
      store,
      teamsUrl: URL_SECRET,
      dashboardUrl: null,
      post: async () => {
        if (fail) throw new TeamsError('Teams HTTP 502', 502);
        return 202;
      },
      logger: silent,
    });
    const now = new Date().toISOString();
    assert.equal((await notifier.flush(now)).failed, 1);
    assert.equal((await notifier.flush(now)).failed, 1);
    fail = false;
    assert.equal((await notifier.flush(now)).sent, 1, 'troisieme essai reussi');

    store.enqueueAlerts(['b'], null, now);
    fail = true;
    for (let k = 0; k < 3; k++) await notifier.flush(now);
    assert.equal((await notifier.flush(now)).failed, 0, 'plus aucun essai apres 3 echecs');
    store.close();
  });

  it('n\'envoie pas une issue masquee ou resolue entre-temps', async () => {
    const store = await storeWith([[issue('b', 'p-site', { effective_severity_level: 'critical' })]]);
    const now = new Date().toISOString();
    store.enqueueAlerts(['b'], null, now);
    store.addMask({ issueId: 'b', reason: 'Accepte', author: 'Alex', createdAt: now, expiresAt: null });
    const posts: string[] = [];
    const notifier = new AlertNotifier({ store, teamsUrl: URL_SECRET, dashboardUrl: null, post: async (_u, p) => (posts.push(p), 202), logger: silent });
    assert.deepEqual(await notifier.flush(now), { sent: 0, failed: 0, dropped: 1, error: null });
    assert.equal(posts.length, 0);
    store.close();
  });

  it('sans TEAMS_WEBHOOK_URL : les alertes ne s\'accumulent pas', async () => {
    const store = await storeWith([[issue('b', 'p-site', { effective_severity_level: 'critical' })]]);
    store.enqueueAlerts(['b'], null, new Date().toISOString());
    const notifier = new AlertNotifier({ store, teamsUrl: null, dashboardUrl: null, logger: silent });
    assert.equal((await notifier.flush(new Date().toISOString())).dropped, 1);
    assert.equal(store.dueAlerts(3).length, 0);
    await assert.rejects(notifier.test(new Date().toISOString()), /TEAMS_WEBHOOK_URL/);
    store.close();
  });
});

describe('correctifs de la relecture', () => {
  it('une alerte epuisee (3 echecs) n\'empeche pas une nouvelle alerte plus tard', async () => {
    const store = await storeWith([[issue('x', 'p-site', { effective_severity_level: 'critical' })]]);
    const now = new Date().toISOString();
    store.enqueueAlerts(['x'], null, now);
    const notifier = new AlertNotifier({ store, teamsUrl: URL_SECRET, dashboardUrl: null, post: async () => { throw new TeamsError('HTTP 400', 400); }, logger: silent });
    for (let k = 0; k < 3; k++) await notifier.flush(now);
    assert.equal(store.dueAlerts(3).length, 0, 'epuisee');
    assert.equal(store.enqueueAlerts(['x'], null, now), 1, 'issue reintroduite : nouvelle alerte acceptee');
    store.close();
  });

  it('deux envois simultanes ne postent pas deux fois la meme alerte', async () => {
    const store = await storeWith([[issue('x', 'p-site', { effective_severity_level: 'critical' })]]);
    const now = new Date().toISOString();
    store.enqueueAlerts(['x'], null, now);
    let posts = 0;
    let release: () => void = () => {};
    const notifier = new AlertNotifier({
      store,
      teamsUrl: URL_SECRET,
      dashboardUrl: null,
      post: () => new Promise<number>((r) => { posts += 1; release = () => r(202); }),
      logger: silent,
    });
    const first = notifier.flush(now);
    const second = notifier.flush(now);
    await new Promise((r) => setTimeout(r, 10));
    release();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(posts, 1);
    assert.equal(a.sent + b.sent, 1);
    store.close();
  });

  it('une alerte reservee par un autre processus n\'est pas reprise (sauf reservation perimee)', async () => {
    const store = await storeWith([[issue('x', 'p-site', { effective_severity_level: 'critical' })]]);
    const t0 = '2026-11-27T10:00:00.000Z';
    store.enqueueAlerts(['x'], null, t0);
    assert.equal(store.claimAlerts(3, t0).length, 1, 'processus A reserve');
    assert.equal(store.claimAlerts(3, '2026-11-27T10:01:00.000Z').length, 0, 'processus B : rien');
    assert.equal(store.claimAlerts(3, '2026-11-27T10:30:00.000Z').length, 1, 'A mort en plein envoi : reprise apres 10 min');
    store.close();
  });

  it('URL Teams illisible : erreur sans l\'URL ni la signature', async () => {
    await assert.rejects(postToTeams('https://exa mple.com/x?sig=SECRET123', '{}'), (e: unknown) => e instanceof TeamsError && !e.message.includes('SECRET123'));
    await assert.rejects(
      postToTeams(URL_SECRET, '{}', { fetch: async () => { throw new TypeError(`Failed to parse URL from ${URL_SECRET}`); }, sleep: async () => {} }),
      (e: unknown) => e instanceof TeamsError && !e.message.includes('SECRET123') && !e.message.includes('sig=S'),
    );
  });
});

describe('en attente d\'un correctif', () => {
  const noFix = { coordinates: [{ is_upgradeable: false, is_patchable: false, representations: [{ dependency: { package_name: 'qs', package_version: '6.16.0' } }] }] };
  const withFix = { coordinates: [{ is_upgradeable: true, representations: [{ dependency: { package_name: 'qs', package_version: '6.16.0' } }] }] };

  it('correctif apparu : issue demasquee et carte « correctif disponible », meme en severite moyenne', async () => {
    const store = await storeWith([[issue('q', 'p-site', { effective_severity_level: 'medium', ...noFix })]]);
    store.addMask({ issueId: 'q', reason: 'Pas de correctif publie', author: 'Alex', createdAt: new Date().toISOString(), expiresAt: null, kind: 'awaiting_fix' });

    // Collecte sans changement : rien.
    const same = await collect({ client: { listProjects: async () => PROJECTS, listIssues: async () => [issue('q', 'p-site', { effective_severity_level: 'medium', ...noFix })] }, store, settings }, 'cli');
    assert.equal(same.fixAvailable.length, 0);
    assert.equal(store.activeMasks(new Date().toISOString()).get('q')?.kind, 'awaiting_fix');

    // Snyk propose une montee de version.
    const result = await collect({ client: { listProjects: async () => PROJECTS, listIssues: async () => [issue('q', 'p-site', { effective_severity_level: 'medium', ...withFix })] }, store, settings }, 'cli');
    assert.deepEqual(result.fixAvailable.map((i) => i.id), ['q']);
    assert.equal(store.activeMasks(new Date().toISOString()).has('q'), false, 'demasquee');
    assert.match(store.maskHistory('q')[0]?.removedBy ?? '', /correctif disponible/);

    const posts: string[] = [];
    const notifier = new AlertNotifier({ store, teamsUrl: URL_SECRET, dashboardUrl: null, post: async (_u, p) => (posts.push(p), 202), logger: silent });
    const out = await notifier.handle(result);
    assert.equal(out.sent, 1);
    assert.equal(posts.length, 1);
    assert.match(posts[0]!, /correctif disponible pour 1 issue/);
    assert.equal(store.alerts()[0]?.kind, 'fix_available');
    store.close();
  });

  it('un masque « risque accepte » ne se leve pas tout seul', async () => {
    const store = await storeWith([[issue('q', 'p-site', noFix)]]);
    store.addMask({ issueId: 'q', reason: 'Accepte', author: 'Alex', createdAt: new Date().toISOString(), expiresAt: null });
    const result = await collect({ client: { listProjects: async () => PROJECTS, listIssues: async () => [issue('q', 'p-site', withFix)] }, store, settings }, 'cli');
    assert.equal(result.fixAvailable.length, 0);
    assert.equal(store.activeMasks(new Date().toISOString()).has('q'), true);
    store.close();
  });
});
