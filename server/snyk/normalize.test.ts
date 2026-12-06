import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PROJECTS, issue, project, settings } from './fixtures.ts';
import {
  categoryOf,
  isFixable,
  issueKind,
  issueState,
  normalizeCollection,
  normalizeIssue,
  normalizeProject,
  projectKind,
  repoOf,
} from './normalize.ts';
import { parseSnykSettings } from './settings.ts';

describe('projets', () => {
  it('extrait le repo et le fichier analyse du nom Snyk', () => {
    assert.equal(repoOf('Brand Sites/Web.App:site/package.json'), 'Brand Sites/Web.App');
    assert.equal(repoOf('Brand Sites/Web.App'), 'Brand Sites/Web.App');
    const p = normalizeProject(project('x', 'Brand Sites/Web.App:site/package.json'), settings);
    assert.equal(p.targetFile, 'site/package.json');
    assert.equal(p.url, 'https://app.eu.snyk.io/org/front/project/x');
  });

  it('classe le type de projet', () => {
    assert.equal(projectKind('sast'), 'code');
    assert.equal(projectKind('dockerfile'), 'container');
    assert.equal(projectKind('yarn'), 'sca');
    assert.equal(projectKind('composer'), 'sca');
  });

  it('categorie : projet exact, puis repo, puis runtime', () => {
    const s = { categories: { 'R:a.json': 'excluded' as const, R: 'tooling' as const } };
    assert.equal(categoryOf('R:a.json', s), 'excluded');
    assert.equal(categoryOf('R:b.json', s), 'tooling');
    assert.equal(categoryOf('Autre', s), 'runtime');
  });

  it('ne garde que les repos suivis et trie par nom', () => {
    const { projects } = normalizeCollection(PROJECTS, [], settings);
    assert.deepEqual(
      projects.map((p) => [p.id, p.category]),
      [
        ['p-code', 'runtime'],
        ['p-task', 'tooling'],
        ['p-site', 'runtime'],
        ['p-docker', 'excluded'],
      ],
    );
  });
});

describe('issues', () => {
  it('normalise une vulnerabilite de dependance', () => {
    const n = normalizeIssue(
      issue('a', 'p-site', {
        effective_severity_level: 'critical',
        problems: [
          { id: 'CVE-2025-7783', source: 'NVD', type: 'vulnerability' },
          { id: 'SNYK-JS-FORMDATA-10841150', source: 'SNYK', type: 'vulnerability' },
        ],
        classes: [{ id: 'CWE-343', source: 'CWE', type: 'weakness' }],
        exploit_details: { maturity_levels: [{ format: 'CVSSv3', level: 'Proof of Concept' }, { format: 'CVSSv4', level: 'Attacked' }] },
        risk: { factors: [], score: { model: 'v1', value: 545 } },
      }),
      settings,
    );
    assert.ok(n);
    assert.equal(n.kind, 'sca');
    assert.equal(n.severity, 'critical');
    assert.equal(n.state, 'open');
    assert.equal(n.packageName, 'form-data');
    assert.equal(n.packageVersion, '2.3.3');
    assert.deepEqual(n.cves, ['CVE-2025-7783']);
    assert.deepEqual(n.cwes, ['CWE-343']);
    assert.equal(n.exploit, 'Attacked');
    assert.equal(n.riskScore, 545);
    assert.equal(n.createdAt, '2025-10-03T12:50:07.644Z');
    assert.equal(n.url, 'https://app.eu.snyk.io/org/front/project/p-site#issue-SNYK-JS-A');
  });

  it('normalise une faille de code avec fichier et ligne', () => {
    const n = normalizeIssue(
      issue('c', 'p-code', {
        type: 'code',
        coordinates: [{ representations: [{ sourceLocation: { file: 'site/src/startServer.ts', region: { start: { line: 464, column: 13 }, end: { line: 464, column: 21 } } } }] }],
      }),
      settings,
    );
    assert.ok(n);
    assert.equal(n.kind, 'code');
    assert.equal(n.file, 'site/src/startServer.ts');
    assert.equal(n.line, 464);
    assert.equal(n.packageName, null);
    assert.equal(n.fixable, false);
  });

  it('ignore "Not Defined" pour la maturite d\'exploit', () => {
    const n = normalizeIssue(issue('d', 'p-site', { exploit_details: { maturity_levels: [{ format: 'CVSSv3', level: 'Not Defined' }] } }), settings);
    assert.equal(n?.exploit, null);
  });

  it('etat : resolue > ignoree > ouverte', () => {
    assert.equal(issueState('resolved', true), 'resolved');
    assert.equal(issueState('open', true), 'ignored');
    assert.equal(issueState('open', false), 'open');
  });

  it('date de resolution depuis resolution.resolved_at', () => {
    const n = normalizeIssue(
      issue('r', 'p-site', { status: 'resolved', updated_at: '2025-12-01T00:00:00Z', resolution: { type: 'disappeared', resolved_at: '2025-10-10T15:26:55.284Z' } }),
      settings,
    );
    assert.equal(n?.resolvedAt, '2025-10-10T15:26:55.284Z');
    assert.equal(normalizeIssue(issue('o', 'p-site'), settings)?.resolvedAt, null);
  });

  it('corrigeable si une montee de version, un patch ou un correctif existe', () => {
    assert.equal(isFixable([{ is_upgradeable: true }]), true);
    assert.equal(isFixable([{ is_patchable: false }, { is_fixable_snyk: true }]), true);
    assert.equal(isFixable([{ is_upgradeable: false, is_fixable_manually: true }]), false);
    assert.equal(isFixable(undefined), false);
  });

  it('famille d\'issue', () => {
    assert.equal(issueKind('package_vulnerability'), 'sca');
    assert.equal(issueKind('license'), 'license');
    assert.equal(issueKind('code'), 'code');
    assert.equal(issueKind('cloud'), 'other');
  });

  it('ecarte les issues hors perimetre ou sans projet', () => {
    const orphan = issue('z', 'p-site');
    orphan.relationships = { ...orphan.relationships!, scan_item: { data: { id: 'env', type: 'environment' } } };
    const { issues } = normalizeCollection(PROJECTS, [issue('a', 'p-site'), issue('b', 'p-out'), orphan], settings);
    assert.deepEqual(issues.map((i) => i.id), ['a']);
  });
});

describe('reglages', () => {
  it('refuse une categorie inconnue', () => {
    assert.throws(() => parseSnykSettings({ ...settings, categories: { X: 'prod' } }), /categorie inconnue/);
  });

  it('refuse une liste de repos vide', () => {
    assert.throws(() => parseSnykSettings({ ...settings, repos: [] }), /repos/);
  });
});

describe('expiration du token', async () => {
  const { parseTokenExpiry } = await import('./service.ts');
  it('accepte AAAA-MM-JJ ou une date ISO, signale une saisie illisible', () => {
    assert.deepEqual(parseTokenExpiry('2027-02-25'), { expiresAt: '2027-02-25', problem: null });
    assert.deepEqual(parseTokenExpiry(' 2027-02-25T10:00:00Z '), { expiresAt: '2027-02-25', problem: null });
    assert.deepEqual(parseTokenExpiry(undefined), { expiresAt: null, problem: null });
    assert.match(parseTokenExpiry('25/02/2027').problem ?? '', /AAAA-MM-JJ/);
  });
});
