/**
 * Diff des collectes et collecte de bout en bout sur une base SQLite en memoire,
 * avec un faux client Snyk. Aucun appel reseau.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { collect, CollectInProgressError } from './collect.ts';
import { diffIssues, type KnownIssue } from './diff.ts';
import { SnykError } from './errors.ts';
import { PROJECTS, issue, settings } from './fixtures.ts';
import { normalizeIssue } from './normalize.ts';
import { SnykStore } from './store.ts';
import type { Issue, Project } from './types.ts';

function known(id: string, state: KnownIssue['state'], severity: KnownIssue['severity'] = 'high', gone = false): [string, KnownIssue] {
  return [id, { id, projectId: 'p-site', state, severity, gone }];
}

function n(i: Issue) {
  const out = normalizeIssue(i, settings);
  assert.ok(out);
  return out;
}

describe('diffIssues', () => {
  it('premiere collecte : aucune "new"', () => {
    assert.deepEqual(diffIssues(new Map(), [n(issue('a', 'p-site'))], { baseline: true }), []);
  });

  it('detecte nouvelles, resolues, reintroduites, ignorees, severite et disparues', () => {
    const before = new Map([
      known('resolu', 'open'),
      known('reintro', 'resolved'),
      known('ignore', 'open'),
      known('designore', 'ignored'),
      known('sev', 'open', 'medium'),
      known('parti', 'open'),
      known('revenu', 'open', 'high', true),
      known('stable', 'open'),
    ]);
    const now = [
      n(issue('nouveau', 'p-site')),
      n(issue('resolu', 'p-site', { status: 'resolved' })),
      n(issue('reintro', 'p-site')),
      n(issue('ignore', 'p-site', { ignored: true })),
      n(issue('designore', 'p-site')),
      n(issue('sev', 'p-site', { effective_severity_level: 'critical' })),
      n(issue('revenu', 'p-site')),
      n(issue('stable', 'p-site')),
    ];
    const events = diffIssues(before, now, { baseline: false });
    assert.deepEqual(
      events.map((e) => `${e.type}:${e.issueId}:${e.from}>${e.to}`).sort(),
      [
        'gone:parti:open>null',
        'ignored:ignore:open>ignored',
        'new:nouveau:null>open',
        'reopened:reintro:resolved>open',
        'reopened:revenu:gone>open',
        'resolved:resolu:open>resolved',
        'severity_changed:sev:medium>critical',
        'unignored:designore:ignored>open',
      ],
    );
  });

  it('une issue deja disparue n\'emet pas "gone" deux fois', () => {
    assert.deepEqual(diffIssues(new Map([known('x', 'open', 'high', true)]), [], { baseline: false }), []);
  });
});

function fakeClient(state: { projects: Project[]; issues: Issue[] }) {
  return {
    listProjects: async () => state.projects,
    listIssues: async () => state.issues,
  };
}

describe('collect', () => {
  it('reference, puis alertes uniquement sur nouvelles critiques/hautes runtime ouvertes', async () => {
    const store = new SnykStore(':memory:');
    const state = { projects: PROJECTS, issues: [issue('a', 'p-site'), issue('b', 'p-site', { status: 'resolved' })] };
    const client = fakeClient(state);
    let clock = Date.parse('2026-11-27T10:00:00Z');
    const now = () => new Date((clock += 1000));

    const first = await collect({ client, store, settings, now }, 'startup');
    assert.equal(first.baseline, true);
    assert.equal(first.projects, 4, 'le projet hors perimetre est ecarte');
    assert.equal(first.issues, 2);
    assert.equal(first.alerts.length, 0);

    state.issues = [
      issue('a', 'p-site', { status: 'resolved' }),
      issue('b', 'p-site'), // reintroduite, haute, runtime -> alerte
      issue('c', 'p-site', { effective_severity_level: 'critical' }), // nouvelle critique runtime -> alerte
      issue('d', 'p-site', { effective_severity_level: 'medium' }), // moyenne -> pas d'alerte
      issue('e', 'p-task', { effective_severity_level: 'critical' }), // outillage -> pas d'alerte
      issue('f', 'p-docker', { effective_severity_level: 'critical' }), // exclu -> pas d'alerte
      issue('g', 'p-site', { effective_severity_level: 'critical', ignored: true }), // ignoree -> pas d'alerte
    ];
    const second = await collect({ client, store, settings, now }, 'schedule');
    assert.equal(second.baseline, false);
    assert.deepEqual(second.alerts.map((a) => a.id).sort(), ['b', 'c']);
    assert.deepEqual(second.alertProjects.map((p) => p.id), ['p-site']);
    assert.equal(second.events.new, 5);
    assert.equal(second.events.reopened, 1);
    assert.equal(second.events.resolved, 1);

    // Etat courant et historique
    assert.equal(store.issues().length, 7);
    assert.equal(store.issues().find((i) => i.id === 'a')?.state, 'resolved');
    assert.equal(store.projects().length, 4);
    assert.equal(store.snapshots().length, 2);
    const counts = store.counts();
    const total = (snapshotId: number) => counts.filter((c) => c.snapshotId === snapshotId).reduce((s, c) => s + c.count, 0);
    assert.equal(total(first.snapshotId), 2);
    assert.equal(total(second.snapshotId), 7);
    assert.ok(store.events().some((e) => e.type === 'reopened' && e.issueId === 'b'));
    store.close();
  });

  it('marque "gone" une issue qui n\'est plus renvoyee', async () => {
    const store = new SnykStore(':memory:');
    const state = { projects: PROJECTS, issues: [issue('a', 'p-site'), issue('b', 'p-site')] };
    await collect({ client: fakeClient(state), store, settings }, 'cli');
    state.issues = [issue('a', 'p-site')];
    const result = await collect({ client: fakeClient(state), store, settings }, 'cli');
    assert.equal(result.events.gone, 1);
    assert.deepEqual(store.issues().map((i) => i.id), ['a']);
    assert.equal(store.issues({ includeGone: true }).length, 2);
    store.close();
  });

  it('enregistre l\'echec sans toucher a l\'etat connu', async () => {
    const store = new SnykStore(':memory:');
    await collect({ client: fakeClient({ projects: PROJECTS, issues: [issue('a', 'p-site')] }), store, settings }, 'cli');
    const failing = {
      listProjects: async () => PROJECTS,
      listIssues: async (): Promise<Issue[]> => {
        throw new SnykError('auth', 'Token Snyk refuse', { status: 401 });
      },
    };
    await assert.rejects(collect({ client: failing, store, settings }, 'schedule'), /Token Snyk refuse/);
    const last = store.lastSnapshot();
    assert.equal(last?.status, 'error');
    assert.match(last?.error ?? '', /Token Snyk refuse/);
    assert.equal(store.lastSnapshot('ok')?.trigger, 'cli');
    assert.equal(store.issues().length, 1);
    store.close();
  });

  it('refuse d\'enregistrer une collecte sans aucun projet du perimetre', async () => {
    const store = new SnykStore(':memory:');
    await assert.rejects(collect({ client: fakeClient({ projects: [], issues: [] }), store, settings }, 'cli'), /Aucun projet/);
    store.close();
  });

  it('refuse deux collectes simultanees', async () => {
    const store = new SnykStore(':memory:');
    let release: () => void = () => {};
    const slow = {
      listProjects: () => new Promise<Project[]>((resolve) => (release = () => resolve(PROJECTS))),
      listIssues: async () => [],
    };
    const firstRun = collect({ client: slow, store, settings }, 'cli');
    await assert.rejects(collect({ client: slow, store, settings }, 'manual'), CollectInProgressError);
    release();
    await firstRun;
    store.close();
  });

  it('purge les snapshots au-dela de la retention', async () => {
    const store = new SnykStore(':memory:');
    const client = fakeClient({ projects: PROJECTS, issues: [] });
    await collect({ client, store, settings, now: () => new Date('2026-01-01T00:00:00Z') }, 'cli');
    const result = await collect({ client, store, settings, now: () => new Date('2026-03-01T00:00:00Z') }, 'cli');
    assert.equal(result.pruned, 1);
    assert.equal(store.snapshots().length, 1);
    store.close();
  });
});

describe('verrou entre processus', () => {
  it('refuse une collecte si un autre processus vivant collecte', async () => {
    const store = new SnykStore(':memory:');
    // process.ppid : un processus bien vivant, autre que celui des tests.
    assert.ok(store.startSnapshot('cli', new Date().toISOString(), { pid: process.ppid }));
    await assert.rejects(collect({ client: fakeClient({ projects: PROJECTS, issues: [] }), store, settings }, 'schedule'), /autre processus/);
    // Au-dela de 15 min, la collecte "running" est consideree interrompue, meme si le pid vit.
    const later = () => new Date(Date.now() + 20 * 60_000);
    assert.ok((await collect({ client: fakeClient({ projects: PROJECTS, issues: [] }), store, settings, now: later }, 'schedule')).snapshotId);
    store.close();
  });

  it('collecte orpheline (processus arrete, ex. redemarrage node --watch) : reprise immediate', async () => {
    const store = new SnykStore(':memory:');
    store.startSnapshot('startup', new Date().toISOString(), { pid: 2_147_000_000 });
    const result = await collect({ client: fakeClient({ projects: PROJECTS, issues: [] }), store, settings }, 'startup');
    assert.ok(result.snapshotId);
    assert.match(store.snapshots().find((s) => s.id !== result.snapshotId)?.error ?? '', /interrompue/);
    store.close();
  });
});
