/**
 * Agregats (synthese, liste, top, tendances, journal) et masquage local, sur une base
 * SQLite en memoire alimentee par de fausses collectes. Aucun appel reseau.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { collect } from './collect.ts';
import { PROJECTS, issue, settings } from './fixtures.ts';
import {
  QueryError,
  buildSummary,
  buildTrend,
  listEvents,
  listIssues,
  parisDay,
  parseFilters,
  parseMaskInput,
  topIssues,
  type Dataset,
} from './queries.ts';
import { SnykStore } from './store.ts';
import type { Issue } from './types.ts';

const NOW = '2026-11-27T12:00:00.000Z';

async function seeded(rounds: { at: string; issues: Issue[] }[]): Promise<SnykStore> {
  const store = new SnykStore(':memory:');
  for (const round of rounds) {
    let clock = Date.parse(round.at);
    await collect(
      { client: { listProjects: async () => PROJECTS, listIssues: async () => round.issues }, store, settings, now: () => new Date((clock += 1000)) },
      'cli',
    );
  }
  return store;
}

function dataset(store: SnykStore, now = NOW): Dataset {
  return { projects: store.projects(), issues: store.issues(), masks: store.activeMasks(now), lastSuccess: store.lastSnapshot('ok') };
}

const ISSUES: Issue[] = [
  issue('crit-exploit', 'p-site', { effective_severity_level: 'critical', exploit_details: { maturity_levels: [{ format: 'CVSSv4', level: 'Attacked' }] }, risk: { factors: [], score: { model: 'v1', value: 500 } } }),
  issue('crit-risk', 'p-site', { effective_severity_level: 'critical', risk: { factors: [], score: { model: 'v1', value: 900 } } }),
  issue('high-fix', 'p-site', { coordinates: [{ is_upgradeable: true, representations: [{ dependency: { package_name: 'next', package_version: '13.3.4' } }] }] }),
  issue('med', 'p-site', { effective_severity_level: 'medium', created_at: '2026-11-20T00:00:00Z' }),
  issue('code', 'p-code', { type: 'code', effective_severity_level: 'high', title: 'Path Traversal', coordinates: [{ representations: [{ sourceLocation: { file: 'site/src/startServer.ts' } }] }] }),
  issue('ign', 'p-site', { ignored: true }),
  issue('res', 'p-site', { status: 'resolved' }),
  issue('tool', 'p-task', { effective_severity_level: 'critical' }),
  issue('excl', 'p-docker', { effective_severity_level: 'critical' }),
];

describe('parseFilters', () => {
  it('valeurs par defaut', () => {
    const f = parseFilters({});
    assert.deepEqual(f.categories, ['runtime', 'tooling']);
    assert.deepEqual(f.states, ['open']);
    assert.equal(f.sort, 'priority');
    assert.equal(f.limit, 50);
  });

  it('listes separees par des virgules', () => {
    const f = parseFilters({ severity: 'critical,high', kind: 'sca', state: 'open,masked', fixable: 'true', project: 'a,b' });
    assert.deepEqual(f.severities, ['critical', 'high']);
    assert.deepEqual(f.kinds, ['sca']);
    assert.deepEqual(f.states, ['open', 'masked']);
    assert.equal(f.fixable, true);
    assert.deepEqual(f.projectIds, ['a', 'b']);
  });

  it('refuse les valeurs inconnues avec un message utile', () => {
    assert.throws(() => parseFilters({ severity: 'urgent' }), (e: unknown) => e instanceof QueryError && /critical, high/.test(e.message));
    assert.throws(() => parseFilters({ limit: '9999' }), QueryError);
    assert.throws(() => parseFilters({ since: 'hier' }), QueryError);
    assert.throws(() => parseFilters({ fixable: 'oui' }), QueryError);
  });
});

describe('synthese', () => {
  it('compte par projet et par severite, hors exclus par defaut', async () => {
    const store = await seeded([{ at: NOW, issues: ISSUES }]);
    const s = buildSummary(dataset(store), parseFilters({}));
    assert.deepEqual(s.projects.map((p) => p.id).sort(), ['p-code', 'p-site', 'p-task']);
    const site = s.projects.find((p) => p.id === 'p-site');
    assert.ok(site);
    assert.deepEqual(site.open, { critical: 2, high: 1, medium: 1, low: 0, info: 0 });
    assert.equal(site.openTotal, 4);
    assert.equal(site.fixableOpen, 1);
    assert.equal(site.ignored, 1);
    assert.equal(site.resolved, 1);
    assert.equal(s.totals.open.critical, 3, 'critique outillage incluse, exclue non');
    assert.equal(s.byKind.code.high, 1);
    assert.ok(s.updatedAt);
    store.close();
  });

  it('filtre par categorie et par famille', async () => {
    const store = await seeded([{ at: NOW, issues: ISSUES }]);
    assert.equal(buildSummary(dataset(store), parseFilters({ category: 'excluded' })).totals.open.critical, 1);
    assert.equal(buildSummary(dataset(store), parseFilters({ kind: 'code' })).totals.openTotal, 1);
    store.close();
  });
});

describe('liste et top', () => {
  it('trie par priorite : severite, exploit, risque, puis corrigeable', async () => {
    const store = await seeded([{ at: NOW, issues: ISSUES }]);
    const page = listIssues(dataset(store), parseFilters({ category: 'runtime' }));
    assert.deepEqual(page.items.map((i) => i.id), ['crit-exploit', 'crit-risk', 'high-fix', 'code', 'med']);
    assert.equal(page.items[0]?.projectName, 'Brand Sites/Web.App:site/package.json');
    store.close();
  });

  it('filtres : texte, corrigeable, decouverte, etat, pagination', async () => {
    const store = await seeded([{ at: NOW, issues: ISSUES }]);
    const data = dataset(store);
    assert.deepEqual(listIssues(data, parseFilters({ q: 'startserver' })).items.map((i) => i.id), ['code']);
    assert.deepEqual(listIssues(data, parseFilters({ q: 'next' })).items.map((i) => i.id), ['high-fix']);
    assert.deepEqual(listIssues(data, parseFilters({ fixable: 'true' })).items.map((i) => i.id), ['high-fix']);
    assert.deepEqual(listIssues(data, parseFilters({ since: '2026-11-15' })).items.map((i) => i.id), ['med']);
    assert.deepEqual(listIssues(data, parseFilters({ state: 'ignored,resolved' })).items.map((i) => i.id).sort(), ['ign', 'res']);
    const page = listIssues(data, parseFilters({ limit: '2', offset: '1', category: 'runtime' }));
    assert.equal(page.total, 5);
    assert.deepEqual(page.items.map((i) => i.id), ['crit-risk', 'high-fix']);
    store.close();
  });

  it('top : critiques puis hautes ouvertes', async () => {
    const store = await seeded([{ at: NOW, issues: ISSUES }]);
    const top = topIssues(dataset(store), parseFilters({ category: 'runtime' }), 3);
    assert.deepEqual(top.map((i) => i.id), ['crit-exploit', 'crit-risk', 'high-fix']);
    store.close();
  });
});

describe('masquage local', () => {
  it('sort l\'issue des ouvertes, garde un historique, expire', async () => {
    const store = await seeded([{ at: NOW, issues: ISSUES }]);
    store.addMask({ issueId: 'crit-risk', reason: 'Faux positif : code mort', author: 'Alex', createdAt: NOW, expiresAt: '2026-12-31T00:00:00.000Z' });
    let data = dataset(store);
    const site = buildSummary(data, parseFilters({})).projects.find((p) => p.id === 'p-site');
    assert.equal(site?.open.critical, 1);
    assert.equal(site?.masked, 1);
    const masked = listIssues(data, parseFilters({ state: 'masked' })).items;
    assert.deepEqual(masked.map((i) => i.id), ['crit-risk']);
    assert.equal(masked[0]?.mask?.reason, 'Faux positif : code mort');
    assert.ok(!topIssues(data, parseFilters({}), 10).some((i) => i.id === 'crit-risk'));

    // Apres expiration, l'issue redevient ouverte.
    data = dataset(store, '2027-01-01T00:00:00.000Z');
    assert.equal(buildSummary(data, parseFilters({})).projects.find((p) => p.id === 'p-site')?.open.critical, 2);

    // Remasquer remplace ; lever conserve l'historique.
    store.addMask({ issueId: 'crit-risk', reason: 'Correctif prevu sprint 50', author: 'Alex', createdAt: '2026-11-28T00:00:00.000Z', expiresAt: null });
    assert.equal(store.activeMasks(NOW).get('crit-risk')?.reason, 'Correctif prevu sprint 50');
    assert.equal(store.removeMask('crit-risk', 'Alex', '2026-11-29T00:00:00.000Z'), true);
    assert.equal(store.removeMask('crit-risk', 'Alex', '2026-11-29T00:00:00.000Z'), false);
    assert.equal(store.activeMasks(NOW).size, 0);
    assert.equal(store.maskHistory('crit-risk').length, 2);
    store.close();
  });

  it('une issue masquee ne declenche pas d\'alerte', async () => {
    const store = await seeded([{ at: NOW, issues: [issue('a', 'p-site', { status: 'resolved' })] }]);
    store.addMask({ issueId: 'a', reason: 'Accepte', author: 'Alex', createdAt: NOW, expiresAt: null });
    const result = await collect(
      { client: { listProjects: async () => PROJECTS, listIssues: async () => [issue('a', 'p-site', { effective_severity_level: 'critical' })] }, store, settings },
      'cli',
    );
    assert.equal(result.events.reopened, 1);
    assert.equal(result.alerts.length, 0);
    store.close();
  });

  it('valide la saisie', () => {
    assert.deepEqual(parseMaskInput({ reason: ' ok ', author: ' Alex ' }, NOW), { kind: 'accepted', reason: 'ok', author: 'Alex', expiresAt: null });
    assert.equal(parseMaskInput({ reason: 'x', author: 'A', kind: 'awaiting_fix' }, NOW).kind, 'awaiting_fix');
    assert.throws(() => parseMaskInput({ reason: 'x', author: 'A', kind: 'plus-tard' }, NOW), /Type de masque/);
    assert.throws(() => parseMaskInput({ author: 'Alex' }, NOW), /motif/);
    assert.throws(() => parseMaskInput({ reason: 'x' }, NOW), /auteur/);
    assert.throws(() => parseMaskInput({ reason: 'x', author: 'A', expiresAt: '2020-01-01' }, NOW), /futur/);
    assert.throws(() => parseMaskInput({ reason: 'x'.repeat(501), author: 'A' }, NOW), /trop long/);
  });
});

describe('tendances et journal', () => {
  it('historique reconstitue (depuis la 1re issue) avant la 1re collecte, puis un point par jour', async () => {
    const a = (attrs = {}) => issue('a', 'p-site', { created_at: '2026-11-20T10:00:00Z', ...attrs });
    const b = issue('b', 'p-site', { created_at: '2026-11-22T10:00:00Z' });
    const c = issue('c', 'p-site', { created_at: '2026-11-25T12:00:00Z', effective_severity_level: 'critical' });
    const store = await seeded([
      { at: '2026-11-25T08:00:00Z', issues: [a(), b] },
      { at: '2026-11-25T18:00:00Z', issues: [a(), b, c] },
      { at: '2026-11-26T10:00:00Z', issues: [a({ status: 'resolved', resolution: { type: 'disappeared', resolved_at: '2026-11-26T09:00:00Z' } }), b, c] },
    ]);
    const trend = buildTrend(store.counts(), store.events({ limit: 1000 }), store.projects({ includeGone: true }), store.issues(), parseFilters({}), {
      from: '2026-11-19T00:00:00Z',
      days: 8,
      now: '2026-11-26T12:00:00Z',
    });
    assert.equal(trend.firstCollectedDate, '2026-11-25');
    assert.deepEqual(trend.points.map((p) => [p.date, p.reconstructed, p.open.critical, p.open.high, p.resolved]), [
      ['2026-11-20', true, 0, 1, 0],
      ['2026-11-21', true, 0, 1, 0],
      ['2026-11-22', true, 0, 2, 0],
      ['2026-11-23', true, 0, 2, 0],
      ['2026-11-24', true, 0, 2, 0],
      ['2026-11-25', false, 1, 2, 0],
      ['2026-11-26', false, 1, 1, 1],
    ]);
    assert.deepEqual(trend.activity, [
      { date: '2026-11-20', new: 1, reopened: 0, resolved: 0, reconstructed: true },
      { date: '2026-11-22', new: 1, reopened: 0, resolved: 0, reconstructed: true },
      { date: '2026-11-25', new: 1, reopened: 0, resolved: 0, reconstructed: true },
      { date: '2026-11-26', new: 0, reopened: 0, resolved: 1, reconstructed: false },
    ]);

    const events = listEvents(store.events(), dataset(store), { ...parseFilters({}), types: ['new'] });
    assert.deepEqual(events.map((e) => [e.type, e.issueId, e.severity]), [['new', 'c', 'critical']]);
    store.close();
  });

  it('sans collecte : tout est reconstitue jusqu\'a aujourd\'hui', () => {
    const trend = buildTrend([], [], [], [], parseFilters({}), { from: '2026-11-20T00:00:00Z', days: 3, now: '2026-11-22T12:00:00Z' });
    assert.equal(trend.firstCollectedDate, null);
    assert.deepEqual(trend.points, []);
  });

  it('premiere collecte anterieure a la fenetre : rien n\'est reconstitue', async () => {
    const store = await seeded([
      { at: '2026-11-25T08:00:00Z', issues: [issue('a', 'p-site', { created_at: '2026-11-01T00:00:00Z' })] },
      { at: '2026-11-26T08:00:00Z', issues: [issue('a', 'p-site', { created_at: '2026-11-01T00:00:00Z' })] },
    ]);
    const trend = buildTrend(store.counts(), [], store.projects(), store.issues(), parseFilters({}), {
      from: '2026-11-26T00:00:00Z',
      days: 1,
      now: '2026-11-26T12:00:00Z',
      firstCollectedAt: store.firstSuccessAt(),
    });
    assert.equal(trend.firstCollectedDate, '2026-11-25');
    assert.deepEqual(trend.points.map((p) => [p.date, p.reconstructed]), [['2026-11-26', false]]);
    store.close();
  });

  it('jour calcule en heure de Paris', () => {
    assert.equal(parisDay('2026-11-26T23:30:00Z'), '2026-11-27');
    assert.equal(parisDay('2026-07-26T21:59:00Z'), '2026-07-26');
  });
});
