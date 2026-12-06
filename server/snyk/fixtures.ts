/**
 * Donnees de test : projets et issues au format de l'API Snyk, reprises (et anonymisees)
 * des reponses reelles de l'org "front". Aucun appel reseau.
 */
import type { Issue, IssueAttributes, Project, ProjectAttributes } from './types.ts';
import { parseSnykSettings, type SnykSettings } from './settings.ts';

export const ORG_ID = '00000000-0000-4000-8000-000000000001';

export const settings: SnykSettings = parseSnykSettings({
  appUrl: 'https://app.eu.snyk.io',
  orgSlug: 'front',
  excludeRepos: ['Brand Sites/Web.Testing'],
  categories: {
    'Brand Sites/Web.Cms:docker/web/Dockerfile': 'excluded',
    'Brand Sites/Web.App:release/jsonVariableSubstitutionTask/package.json': 'tooling',
  },
  intervalMinutes: 120,
  startupDelayMs: 0,
  dbPath: ':memory:',
  retentionDays: 30,
  manualCooldownMs: 0,
});

export function project(id: string, name: string, attrs: Partial<ProjectAttributes> = {}): Project {
  return {
    id,
    type: 'project',
    attributes: {
      name,
      type: name.includes(':') ? 'yarn' : 'sast',
      target_file: '',
      target_reference: 'master',
      origin: 'azure-repos',
      created: '2025-10-03T12:49:00.000Z',
      status: 'active',
      ...attrs,
    },
    relationships: {
      organization: { data: { id: ORG_ID, type: 'org' } },
      target: { data: { id: 't1', type: 'target' } },
    },
  };
}

export function issue(id: string, projectId: string, attrs: Partial<IssueAttributes> = {}): Issue {
  return {
    id,
    type: 'issue',
    attributes: {
      key: `SNYK-JS-${id.toUpperCase()}`,
      title: `Issue ${id}`,
      type: 'package_vulnerability',
      status: 'open',
      ignored: false,
      effective_severity_level: 'high',
      created_at: '2025-10-03T12:50:07.644Z',
      updated_at: '2025-10-03T12:50:07.644Z',
      coordinates: [
        {
          is_upgradeable: false,
          is_patchable: false,
          is_pinnable: false,
          is_fixable_snyk: false,
          is_fixable_upstream: false,
          representations: [{ dependency: { package_name: 'form-data', package_version: '2.3.3' } }],
        },
      ],
      ...attrs,
    },
    relationships: {
      organization: { data: { id: ORG_ID, type: 'organization' } },
      scan_item: { data: { id: projectId, type: 'project' } },
    },
  };
}

export const PROJECTS: Project[] = [
  project('p-site', 'Brand Sites/Web.App:site/package.json', { target_file: 'site/package.json' }),
  project('p-code', 'Brand Sites/Web.App'),
  project('p-task', 'Brand Sites/Web.App:release/jsonVariableSubstitutionTask/package.json'),
  project('p-docker', 'Brand Sites/Web.Cms:docker/web/Dockerfile', { type: 'dockerfile' }),
  project('p-out', 'Brand Sites/Web.Testing'),
];
