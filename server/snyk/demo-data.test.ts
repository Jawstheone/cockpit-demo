/**
 * Donnees Snyk de la demo : deterministes, coherentes sur 90 jours, et rejouees a l'identique
 * depuis le modele (changeset) pour chaque visiteur. Aucun appel reseau.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_DAYS, demoDataset, demoSnapshot, seedDemoStore, seedDemoStoreFromTemplate } from './demo-data.ts';
import { settings } from './fixtures.ts';
import { SnykService } from './service.ts';
import { SnykStore } from './store.ts';

const NOW = new Date('2026-12-06T10:00:00.000Z');
const quiet = { log() {}, error() {} };

function demoService() {
  return new SnykService({ rawSettings: { ...settings, dbPath: ':memory:' }, env: {}, root: '/demo', demo: true, logger: quiet });
}

/** Tri par cle : l'ordre des lignes a egalite de date depend de l'ordre d'insertion. */
const byKey = <T>(rows: T[]) => rows.map((row) => JSON.stringify(row)).sort();

/** Contenu comparable d'une base : projets, issues, evenements, collectes et masquages. */
function dump(store: SnykStore) {
  return {
    projects: byKey(store.projects({ includeGone: true })),
    issues: byKey(store.issues({ includeGone: true })),
    events: byKey(store.events({ limit: 10_000 })),
    snapshots: store.snapshots(1_000),
    masks: store.maskHistory(),
  };
}

describe('donnees Snyk de demo', () => {
  it('sont deterministes', () => {
    assert.deepEqual(demoSnapshot(demoDataset(), 0, DEMO_DAYS, NOW), demoSnapshot(demoDataset(), 0, DEMO_DAYS, NOW));
    const ids = demoDataset().issues.map((i) => i.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  it('n\'inventent aucun identifiant CVE', () => {
    assert.doesNotMatch(JSON.stringify(demoDataset()), /CVE-\d/);
  });

  it('rejouent le modele a l\'identique', () => {
    const direct = new SnykStore(':memory:');
    seedDemoStore(direct, settings, NOW);
    const replayed = new SnykStore(':memory:');
    seedDemoStoreFromTemplate(replayed, settings, () => new SnykStore(':memory:'), NOW);
    assert.equal(replayed.isBaseline(), false);
    assert.deepEqual(dump(replayed), dump(direct));
    // Les compteurs AUTOINCREMENT suivent : une nouvelle collecte prend l'id suivant.
    assert.equal(replayed.startSnapshot('manual', NOW.toISOString(), { isAlive: () => false }), DEMO_DAYS + 2);
  });
});

describe('service Snyk en demo', () => {
  it('se presente comme configure, sans jeton ni reseau', () => {
    const status = demoService().status();
    assert.equal(status.configured, true);
    assert.equal(status.token.mode, 'oauth');
    assert.ok(status.lastSuccess);
  });

  it('couvre 3 poles, 90 jours de tendance et un journal varie', () => {
    const snyk = demoService();
    assert.deepEqual(snyk.scope({}).map((o) => o.slug).sort(), ['api-a1B2c3D4', 'devops-k3L4m5N6', 'front']);
    assert.equal(snyk.trend({}).points.length, 90);
    const types = new Set<string>(snyk.events({ days: 30 }).map((e) => e.type));
    for (const type of ['new', 'resolved', 'ignored']) assert.ok(types.has(type), type);
    const summary = snyk.summary({});
    assert.ok(summary.totals.openTotal > 50);
    assert.ok(summary.totals.open.critical > 0);
    assert.ok(summary.totals.resolved > 0);
  });

  it('montre des masquages, un top et un prompt de remediation', () => {
    const snyk = demoService();
    const masks = snyk.masks({});
    assert.ok(masks.some((m) => m.kind === 'accepted'));
    assert.ok(masks.some((m) => m.kind === 'awaiting_fix'));
    const top = snyk.top({});
    assert.ok(top.length > 0);
    const prompt = snyk.prompt({ repo: top[0]?.repo });
    assert.ok(prompt.open > 0);
    assert.match(prompt.text, /^# Mission/);
  });

  it('rafraichit depuis le faux client sans nouvelle anomalie', async () => {
    const snyk = demoService();
    const before = snyk.summary({}).totals.openTotal;
    const result = await snyk.collect('manual');
    assert.equal(result.baseline, false);
    assert.equal(snyk.summary({}).totals.openTotal, before);
  });
});
