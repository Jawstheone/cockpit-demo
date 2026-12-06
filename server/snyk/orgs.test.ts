/**
 * Multi-orgs ("poles" Front / Api / Devops) : collecte de toutes les orgs du groupe, repos entrant
 * dans le perimetre, filtres et arbre des selecteurs, tendances, migration de la base. Aucun appel reseau.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collect } from './collect.ts';
import { issue, project, settings } from './fixtures.ts';
import { azureProjectOf, issueKind, isInScope, isOrgInScope, normalizeProject, projectKind } from './normalize.ts';
import { buildScope, buildSummary, buildTrend, listIssues, parseFilters, type Dataset } from './queries.ts';
import { parseSnykSettings } from './settings.ts';
import { SnykStore } from './store.ts';
import type { Issue, Org, Project } from './types.ts';

const FRONT = '00000000-0000-4000-8000-000000000001';
const API = '00000000-0000-4000-8000-000000000002';
const DEVOPS = '00000000-0000-4000-8000-000000000003';

const org = (id: string, name: string, slug: string): Org => ({ id, type: 'org', attributes: { name, slug } });
const ORGS = [org(FRONT, 'Front', 'front'), org(API, 'Api', 'api-a1B2'), org(DEVOPS, 'Devops', 'devops-k3L4')];

const BY_ORG: Record<string, Project[]> = {
  [FRONT]: [
    project('f-site', 'Brand Sites/Web.App:site/package.json', { target_file: 'site/package.json' }),
    project('f-test', 'Brand Sites/Web.Testing:package.json'),
    project('f-pro', 'Partners/PartnersApi:PartnersApi.csproj', { type: 'nuget' }),
  ],
  [API]: [project('a-orders', 'Platform APIs/Orders.Api:Orders.csproj', { type: 'nuget' })],
  [DEVOPS]: [project('d-tf', 'Devops/Infra.Terraform:modules/storage/main.tf', { type: 'terraformconfig' })],
};

function multiClient(issuesByOrg: Record<string, Issue[]>, projectsByOrg: Record<string, Project[]> = BY_ORG, orgs = ORGS) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      listOrgs: async () => orgs,
      listProjects: async (_q: unknown, orgId?: string) => {
        calls.push(`projects:${orgId}`);
        return projectsByOrg[orgId ?? ''] ?? [];
      },
      listIssues: async (_q: unknown, orgId?: string) => {
        calls.push(`issues:${orgId}`);
        return issuesByOrg[orgId ?? ''] ?? [];
      },
    },
  };
}

const iac = (id: string, projectId: string, extra: Partial<Issue['attributes']> = {}) =>
  issue(id, projectId, { type: 'config', title: 'Storage container allows public access', coordinates: [{ is_fixable_manually: false }], ...extra });

function dataset(store: SnykStore, now = '2026-12-01T12:00:00Z'): Dataset {
  return { projects: store.projects(), issues: store.issues(), masks: store.activeMasks(now), lastSuccess: store.lastSnapshot('ok') };
}

describe('reglages et normalisation multi-orgs', () => {
  it('perimetre par exclusion de repos et filtre d\'orgs optionnel', () => {
    assert.equal(isInScope('Brand Sites/Web.Testing:package.json', settings), false);
    assert.equal(isInScope('Devops/CHARLIE:main.tf', settings), true);
    const front = { id: FRONT, name: 'Front', slug: 'front' };
    assert.equal(isOrgInScope(front, settings), true);
    assert.equal(isOrgInScope(front, { orgs: ['api', 'devops'] }), false);
    assert.equal(isOrgInScope({ id: API, name: 'Api', slug: 'api-a1B2' }, { orgs: ['API'] }), true);
  });

  it('refuse l\'ancien reglage "repos" et une liste d\'orgs vide', () => {
    assert.throws(() => parseSnykSettings({ ...settings, repos: ['X'] }), /excludeRepos/);
    assert.throws(() => parseSnykSettings({ ...settings, orgs: [] }), /orgs/);
  });

  it('projet rattache a son org, lien Snyk sur le slug de l\'org, projet Azure', () => {
    const p = normalizeProject(project('x', 'Platform APIs/Orders.Api:Orders.csproj'), settings, { id: API, slug: 'api-a1B2', name: 'Api' });
    assert.equal(p.orgName, 'Api');
    assert.equal(p.azureProject, 'Platform APIs');
    assert.equal(p.url, 'https://app.eu.snyk.io/org/api-a1B2/project/x');
    assert.equal(azureProjectOf('SansSlash'), '');
  });

  it('infrastructure as code : projets Terraform et issues "config"', () => {
    assert.equal(projectKind('terraformconfig'), 'iac');
    assert.equal(projectKind('k8sconfig'), 'iac');
    assert.equal(projectKind('nuget'), 'sca');
    assert.equal(issueKind('config'), 'iac');
  });
});

describe('collecte multi-orgs', () => {
  it('parcourt chaque org, ecarte les repos exclus, liens par org', async () => {
    const store = new SnykStore(':memory:');
    const { client, calls } = multiClient({ [FRONT]: [issue('i-site', 'f-site'), issue('i-test', 'f-test')], [API]: [issue('i-api', 'a-orders')], [DEVOPS]: [iac('i-tf', 'd-tf')] });
    const result = await collect({ client, store, settings }, 'cli');
    assert.deepEqual(result.orgs.map((o) => o.name), ['Front', 'Api', 'Devops']);
    assert.deepEqual(calls.sort(), [`issues:${API}`, `issues:${DEVOPS}`, `issues:${FRONT}`, `projects:${API}`, `projects:${DEVOPS}`, `projects:${FRONT}`].sort());
    assert.deepEqual(store.projects().map((p) => [p.orgName, p.id]).sort(), [['Api', 'a-orders'], ['Devops', 'd-tf'], ['Front', 'f-pro'], ['Front', 'f-site']]);
    const tf = store.issues().find((i) => i.id === 'i-tf');
    assert.equal(tf?.kind, 'iac');
    assert.equal(tf?.url, 'https://app.eu.snyk.io/org/devops-k3L4/project/d-tf#issue-SNYK-JS-I-TF');
    assert.equal(store.issues().some((i) => i.id === 'i-test'), false);
  });

  it('filtre "orgs" des reglages', async () => {
    const store = new SnykStore(':memory:');
    const { client, calls } = multiClient({});
    await collect({ client, store, settings: { ...settings, orgs: ['Devops'] } }, 'cli');
    assert.deepEqual(calls.sort(), [`issues:${DEVOPS}`, `projects:${DEVOPS}`]);
  });

  it('un repo qui entre dans le perimetre sert de reference : ni "new" ni alerte', async () => {
    const store = new SnykStore(':memory:');
    const frontOnly = { [FRONT]: BY_ORG[FRONT] ?? [] };
    const critical = { effective_severity_level: 'critical' as const };
    // 1re collecte (reference) : seulement Front.
    await collect({ client: multiClient({ [FRONT]: [issue('old', 'f-site')] }, frontOnly, [ORGS[0]!]).client, store, settings }, 'cli');
    // 2e : arrivee des poles Api et Devops (anciennes issues critiques), et une vraie nouveaute sur Front.
    const second = await collect(
      {
        client: multiClient({ [FRONT]: [issue('old', 'f-site'), issue('fresh', 'f-site', critical)], [API]: [issue('legacy', 'a-orders', critical)], [DEVOPS]: [iac('tf', 'd-tf', critical)] }).client,
        store,
        settings,
      },
      'cli',
    );
    assert.deepEqual(second.newRepos, ['Devops/Infra.Terraform', 'Platform APIs/Orders.Api']);
    assert.equal(second.events.new, 1);
    assert.deepEqual(second.alerts.map((a) => a.id), ['fresh']);
    // 3e : une nouvelle issue sur un repo desormais connu est bien "new".
    const third = await collect(
      {
        client: multiClient({ [FRONT]: [issue('old', 'f-site'), issue('fresh', 'f-site', critical)], [API]: [issue('legacy', 'a-orders', critical), issue('next', 'a-orders', critical)], [DEVOPS]: [iac('tf', 'd-tf', critical)] }).client,
        store,
        settings,
      },
      'cli',
    );
    assert.deepEqual(third.alerts.map((a) => a.id), ['next']);
  });
});

describe('requetes par pole et par repo', () => {
  async function seeded() {
    const store = new SnykStore(':memory:');
    await collect(
      {
        client: multiClient({
          [FRONT]: [issue('s1', 'f-site', { effective_severity_level: 'critical' }), issue('s2', 'f-site'), issue('p1', 'f-pro', { effective_severity_level: 'medium' })],
          [API]: [issue('a1', 'a-orders')],
          [DEVOPS]: [iac('t1', 'd-tf'), iac('t2', 'd-tf', { status: 'resolved' })],
        }).client,
        store,
        settings,
      },
      'cli',
    );
    return store;
  }

  it('filtres org et repo', async () => {
    const data = dataset(await seeded());
    assert.equal(buildSummary(data, parseFilters({})).totals.openTotal, 5);
    assert.equal(buildSummary(data, parseFilters({ org: 'front' })).totals.openTotal, 3);
    assert.equal(buildSummary(data, parseFilters({ org: 'front,api-a1B2' })).totals.openTotal, 4);
    assert.equal(buildSummary(data, parseFilters({ repo: 'Brand Sites/Web.App' })).totals.openTotal, 2);
    assert.deepEqual(buildSummary(data, parseFilters({ org: 'devops-k3L4' })).byKind.iac.high, 1);
    const page = listIssues(data, parseFilters({ org: 'api-a1B2' }));
    assert.deepEqual(page.items.map((i) => [i.id, i.orgName, i.repo]), [['a1', 'Api', 'Platform APIs/Orders.Api']]);
  });

  it('arbre poles > projets Azure > repos avec les issues ouvertes', async () => {
    const scope = buildScope(dataset(await seeded()), parseFilters({}));
    assert.deepEqual(
      scope.map((o) => [o.name, o.slug, o.openTotal, o.azureProjects.map((a) => [a.name, a.repos.map((r) => [r.name, r.openTotal, r.open.critical])])]),
      [
        ['Api', 'api-a1B2', 1, [['Platform APIs', [['Orders.Api', 1, 0]]]]],
        ['Devops', 'devops-k3L4', 1, [['Devops', [['Infra.Terraform', 1, 0]]]]],
        ['Front', 'front', 3, [['Brand Sites', [['Web.App', 2, 1]]], ['Partners', [['PartnersApi', 1, 0]]]]],
      ],
    );
  });

  it('tendance : un pole arrive apres la 1re collecte est reconstitue jusqu\'a sa propre 1re collecte', async () => {
    const store = new SnykStore(':memory:');
    const frontOnly = { [FRONT]: BY_ORG[FRONT] ?? [] };
    const at = (iso: string) => {
      let clock = Date.parse(iso);
      return () => new Date((clock += 1000));
    };
    const frontIssues = [issue('f', 'f-site', { created_at: '2026-11-01T00:00:00Z' })];
    const apiIssues = [issue('a', 'a-orders', { created_at: '2026-11-20T00:00:00Z' })];
    await collect({ client: multiClient({ [FRONT]: frontIssues }, frontOnly, [ORGS[0]!]).client, store, settings, now: at('2026-11-25T08:00:00Z') }, 'cli');
    await collect({ client: multiClient({ [FRONT]: frontIssues }, frontOnly, [ORGS[0]!]).client, store, settings, now: at('2026-11-26T08:00:00Z') }, 'cli');
    await collect({ client: multiClient({ [FRONT]: frontIssues, [API]: apiIssues }).client, store, settings, now: at('2026-11-28T08:00:00Z') }, 'cli');
    const trend = (query: Record<string, string>) =>
      buildTrend(store.counts(), store.events({ limit: 1000 }), store.projects({ includeGone: true }), store.issues(), parseFilters(query), {
        from: '2026-11-24T00:00:00Z',
        days: 5,
        now: '2026-11-28T12:00:00Z',
        firstCollectedAt: store.firstSuccessAt(),
      }).points.map((p) => [p.date, p.openTotal]);
    // Pole Api seul : pas de creux a 0 les 25 et 26 (avant son arrivee), l'issue existait deja.
    assert.deepEqual(trend({ org: 'api-a1B2' }), [['2026-11-24', 1], ['2026-11-25', 1], ['2026-11-26', 1], ['2026-11-28', 1]]);
    // Tous poles : pas de marche le 28.
    assert.deepEqual(trend({}), [['2026-11-24', 2], ['2026-11-25', 2], ['2026-11-26', 2], ['2026-11-28', 2]]);
  });
});

describe('migration de la base', () => {
  it('ajoute org et projet Azure aux projets d\'une base existante', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snyk-migrate-'));
    const file = path.join(dir, 'snyk.db');
    const db = new DatabaseSync(file);
    db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, repo TEXT NOT NULL, target_file TEXT NOT NULL, branch TEXT,
      type TEXT NOT NULL, kind TEXT NOT NULL, category TEXT NOT NULL, status TEXT NOT NULL, url TEXT NOT NULL,
      first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, gone INTEGER NOT NULL DEFAULT 0)`);
    db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 0)').run(
      'p', 'Brand Sites/Web.App:package.json', 'Brand Sites/Web.App', 'package.json', 'npm', 'sca', 'runtime', 'active', 'u', '2026-01-01', '2026-01-01',
    );
    db.close();
    const store = new SnykStore(file);
    try {
      const [p] = store.projects();
      assert.equal(p?.azureProject, 'Brand Sites');
      assert.equal(p?.orgSlug, '');
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('alerte Teams multi-poles', () => {
  it('indique le pole de chaque issue et les poles concernes', async () => {
    const { buildAlertCard } = await import('./teams.ts');
    const card = JSON.stringify(
      buildAlertCard({
        issues: [
          { id: 'i1', title: 'Injection', severity: 'critical', projectId: 'a', url: 'https://app.eu.snyk.io/x', packageName: 'lib', packageVersion: '1', file: null, line: null, exploit: null, fixable: true, cves: [] },
          { id: 'i2', title: 'Public', severity: 'high', projectId: 'd', url: 'https://app.eu.snyk.io/y', packageName: null, packageVersion: null, file: null, line: null, exploit: null, fixable: false, cves: [] },
        ],
        projects: [
          { id: 'a', name: 'Platform APIs/Orders.Api:Orders.csproj', orgName: 'Api' },
          { id: 'd', name: 'Devops/CHARLIE:main.tf', orgName: 'Devops' },
        ],
        dashboardUrl: null,
        collectedAt: '2026-12-01T10:00:00Z',
      }),
    );
    assert.match(card, /Pôles Api, Devops · projets runtime/);
    assert.match(card, /Api · Orders.Api:Orders.csproj/);
    assert.match(card, /Devops · CHARLIE:main.tf/);
  });
});
