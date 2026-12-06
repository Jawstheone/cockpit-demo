/**
 * Prompt de remediation par repo : contenu autonome (sous-projets, issues), echappement Markdown,
 * masquage via l'API seulement pour un Cockpit local, troncature. Aucun appel reseau.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { collect } from './collect.ts';
import { PROJECTS, issue, project, settings } from './fixtures.ts';
import { PROMPT_MAX_ISSUES, buildRemediationPrompt, type PromptInput } from './prompt.ts';
import { SnykStore } from './store.ts';
import type { Issue, Project } from './types.ts';

const REPO = 'Brand Sites/Web.App';
const NOW = '2026-12-01T10:00:00.000Z';

async function seeded(issues: Issue[], projects: Project[] = PROJECTS): Promise<SnykStore> {
  const store = new SnykStore(':memory:');
  await collect({ client: { listProjects: async () => projects, listIssues: async () => issues }, store, settings, now: () => new Date(NOW) }, 'cli');
  return store;
}

function input(store: SnykStore, extra: Partial<PromptInput> = {}): PromptInput {
  return {
    repo: REPO,
    projects: store.projects(),
    issues: store.issues(),
    masks: store.activeMasks(NOW),
    generatedAt: NOW,
    collectedAt: NOW,
    cockpitUrl: 'http://localhost:5174',
    local: true,
    snykAppUrl: 'https://app.eu.snyk.io',
    ...extra,
  };
}

describe('prompt de remediation par repo', () => {
  it('embarque les sous-projets et les issues ouvertes et masquees du repo seulement', async () => {
    const store = await seeded([
      issue('crit', 'p-site', { effective_severity_level: 'critical', title: 'Injection | pipe', problems: [{ id: 'CVE-2026-1', source: 'NVD', type: 'vulnerability' }] }),
      issue('tool', 'p-task', { effective_severity_level: 'critical' }),
      issue('code', 'p-code', { type: 'code', coordinates: [{ representations: [{ sourceLocation: { file: 'site/src/a.ts', region: { start: { line: 12, column: 1 }, end: { line: 12, column: 2 } } } }] }] }),
      issue('res', 'p-site', { status: 'resolved' }),
      issue('docker', 'p-docker'),
    ]);
    store.addMask({ issueId: 'code', reason: 'protégé par url-guard', author: 'Jane Doe', createdAt: NOW, expiresAt: null });
    const p = buildRemediationPrompt(input(store));
    assert.equal(p.filename, 'remediation-snyk-Web.App.md');
    assert.equal(p.projects, 3);
    assert.equal(p.open, 2);
    assert.equal(p.masked, 1);
    assert.match(p.text, /^# Mission : analyser et corriger les vulnérabilités Snyk du repo Web\.App/);
    assert.match(p.text, /\| site\/package\.json \| Dépendances \(SCA\) \(yarn\) \| runtime \| `p-site` \|/);
    assert.match(p.text, /\| release\/jsonVariableSubstitutionTask\/package\.json \| .* \| outillage \|/);
    // Echappement : un "|" dans un titre Snyk ne casse pas le tableau.
    assert.match(p.text, /\| Critique \| \[Injection \\\| pipe\]\(https:\/\/app\.eu\.snyk\.io\/org\/front\/project\/p-site#issue-SNYK-JS-CRIT\) \| Dépendance \| `form-data@2\.3\.3` \|/);
    assert.match(p.text, /`site\/src\/a\.ts:12`/);
    assert.match(p.text, /masquée \(risque accepté, Jane Doe : protégé par url-guard\)/);
    // Ni resolue, ni autre repo (Drupal).
    assert.ok(!p.text.includes('SNYK-JS-RES') && !p.text.includes('SNYK-JS-DOCKER'));
    // Runtime avant outillage, ouvertes avant masquees.
    assert.ok(p.text.indexOf('SNYK-JS-CRIT') < p.text.indexOf('SNYK-JS-TOOL'));
    assert.ok(p.text.indexOf('SNYK-JS-TOOL') < p.text.indexOf('SNYK-JS-CODE'));
    assert.match(p.text, /npm audit/);
    assert.match(p.text, /Tu attends ma validation avant de modifier quoi que ce soit/);
  });

  it('Cockpit local : masquage par curl ; heberge : renvoi vers l\'interface, sans route d\'ecriture', async () => {
    const store = await seeded([issue('a', 'p-site')]);
    const local = buildRemediationPrompt(input(store)).text;
    assert.match(local, /curl -s -X PUT http:\/\/localhost:5174\/api\/snyk\/issues\/<id Cockpit>\/mask/);
    assert.match(local, /curl -s "http:\/\/localhost:5174\/api\/snyk\/issues\?repo=Brand%20Sites%2FWeb\.App&/);
    const hosted = buildRemediationPrompt(input(store, { cockpitUrl: 'https://cockpit.example.com/', local: false })).text;
    assert.ok(!hosted.includes('-X PUT'));
    assert.match(hosted, /je fais les masquages moi-même dans Cockpit \(https:\/\/cockpit\.example\.com\/#snyk\?org=front&repo=Brand\+Sites%2FWeb\.App/);
    assert.ok(!hosted.includes('localhost'));
  });

  it('tronque au-dela de la limite et donne la route de la liste complete', async () => {
    const many = Array.from({ length: PROMPT_MAX_ISSUES + 5 }, (_, i) => issue(`n${i}`, 'p-site', { effective_severity_level: i < 3 ? 'critical' : 'low' }));
    const p = buildRemediationPrompt(input(await seeded(many)));
    assert.equal(p.truncated, 5);
    assert.match(p.text, /Liste tronquée : 5 issue\(s\) moins prioritaire\(s\)/);
    assert.equal(p.text.match(/^\| Basse \|/gm)?.length, PROMPT_MAX_ISSUES - 3);
  });

  it('pistes adaptees : NuGet et Terraform', async () => {
    const projects = [
      project('n', 'Platform APIs/Orders.Api:Orders.csproj', { type: 'nuget' }),
      project('t', 'Platform APIs/Orders.Api:infra/main.tf', { type: 'terraformconfig' }),
    ];
    const store = await seeded([], projects);
    const p = buildRemediationPrompt(input(store, { repo: 'Platform APIs/Orders.Api' }));
    assert.match(p.text, /dotnet list package --vulnerable --include-transitive/);
    assert.match(p.text, /Ne lance jamais `terraform plan` ni `apply`/);
    assert.match(p.text, /Aucune issue ouverte ni masquée/);
    assert.ok(!p.text.includes('npm audit'));
  });
});
