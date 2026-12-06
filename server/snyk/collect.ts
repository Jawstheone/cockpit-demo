/**
 * Job de collecte : projets + issues Snyk -> normalisation -> evenements -> SQLite.
 * Appele par le planificateur du serveur (demarrage + toutes les 2 h), la route
 * POST /api/snyk/collect et le script `npm run snyk:collect`.
 */
import type { SnykClient } from './client.ts';
import { alertableEvents, diffIssues, type IssueEvent } from './diff.ts';
import { SnykError } from './errors.ts';
import { defaultOrg, isOrgInScope, normalizeCollection, orgRef, type NormalizedIssue, type NormalizedProject, type OrgRef } from './normalize.ts';
import type { SnykSettings } from './settings.ts';
import type { SnapshotTrigger, SnykStore } from './store.ts';

export interface CollectResult {
  snapshotId: number;
  trigger: SnapshotTrigger;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  baseline: boolean;
  orgs: OrgRef[];
  /** Repos vus pour la premiere fois : leurs issues servent de reference (pas d'evenement "new"). */
  newRepos: string[];
  projects: number;
  issues: number;
  events: Record<IssueEvent['type'], number>;
  /** Nouvelles (ou reintroduites) issues critiques / hautes ouvertes sur un projet runtime. */
  alerts: NormalizedIssue[];
  /** Projets concernes par les alertes, pour les messages. */
  alertProjects: NormalizedProject[];
  /** Issues "en attente d'un correctif" devenues corrigeables : demasquees, a signaler. */
  fixAvailable: NormalizedIssue[];
  pruned: number;
}

export interface CollectDeps {
  /** Sans listOrgs (client mono-org des tests) : une seule org, celle des reglages. */
  client: Pick<SnykClient, 'listProjects' | 'listIssues'> & Partial<Pick<SnykClient, 'listOrgs'>>;
  store: SnykStore;
  settings: SnykSettings;
  now?: () => Date;
}

export class CollectInProgressError extends Error {
  constructor(message = 'Une collecte Snyk est deja en cours') {
    super(message);
    this.name = 'CollectInProgressError';
  }
}

let running: Promise<CollectResult> | null = null;

export function isCollecting(): boolean {
  return running !== null;
}

/** Lance une collecte ; refuse si une autre tourne deja dans ce processus. */
export function collect(deps: CollectDeps, trigger: SnapshotTrigger): Promise<CollectResult> {
  if (running) return Promise.reject(new CollectInProgressError());
  running = runCollect(deps, trigger).finally(() => {
    running = null;
  });
  return running;
}

async function runCollect(deps: CollectDeps, trigger: SnapshotTrigger): Promise<CollectResult> {
  const { client, store, settings } = deps;
  const now = deps.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const snapshotId = store.startSnapshot(trigger, startedAt);
  if (snapshotId === null) throw new CollectInProgressError('Une collecte Snyk est deja en cours (autre processus ?)');
  try {
    const orgs = client.listOrgs ? (await client.listOrgs()).map(orgRef).filter((o) => isOrgInScope(o, settings)) : [defaultOrg(settings)];
    if (!orgs.length) throw new SnykError('invalid_response', `Aucune org Snyk suivie (reglage "orgs" : ${settings.orgs?.join(', ') ?? 'toutes'})`);
    // Org par org (projets et issues en parallele) ; les issues de chaque org en une passe : moins
    // d'appels qu'un passage par projet. Une org en echec fait echouer la collecte entiere : une
    // collecte partielle marquerait ses issues "disparues".
    const projects: NormalizedProject[] = [];
    const issues: NormalizedIssue[] = [];
    for (const org of orgs) {
      const orgId = org.id || undefined;
      const [rawProjects, rawIssues] = await Promise.all([client.listProjects({}, orgId), client.listIssues({}, orgId)]);
      const batch = normalizeCollection(rawProjects, rawIssues, settings, org);
      projects.push(...batch.projects);
      issues.push(...batch.issues);
    }
    projects.sort((x, y) => x.orgName.localeCompare(y.orgName) || x.name.localeCompare(y.name));
    if (!projects.length) {
      // Garde-fou : sans projet, on marquerait tout l'historique "disparu".
      throw new SnykError('invalid_response', `Aucun projet Snyk dans les orgs suivies (${orgs.map((o) => o.name).join(', ')})`);
    }

    const baseline = store.isBaseline();
    // Repo jamais vu (nouvelle org, repo importe dans Snyk) : ses issues existantes ne sont pas "nouvelles".
    const knownRepos = new Set(store.projects({ includeGone: true }).map((p) => p.repo));
    const repoOfProject = new Map(projects.map((p) => [p.id, p.repo]));
    const newRepos = baseline ? [] : [...new Set(projects.map((p) => p.repo))].filter((r) => !knownRepos.has(r)).sort();
    const events = diffIssues(store.knownIssues(), issues, {
      baseline,
      isBaseline: (issue) => !knownRepos.has(repoOfProject.get(issue.projectId) ?? ''),
    });
    const finishedAt = now().toISOString();
    store.saveCollection({ snapshotId, finishedAt, projects, issues, events, baseline });
    const pruned = store.prune(finishedAt, settings.retentionDays);

    const byId = new Map(issues.map((i) => [i.id, i]));
    const projectById = new Map(projects.map((p) => [p.id, p]));
    // Une issue masquee localement ne declenche pas d'alerte.
    const masks = store.activeMasks(finishedAt);
    const alerts = alertableEvents(events, byId, (id) => projectById.get(id)?.category === 'runtime').filter((a) => !masks.has(a.id));
    const alertProjects = [...new Set(alerts.map((a) => a.projectId))].map((id) => projectById.get(id)).filter((p): p is NormalizedProject => Boolean(p));
    // Correctif apparu pour une issue mise en attente : on leve son masque et on la signale.
    const fixable = new Set(issues.filter((i) => i.fixable && i.state !== 'resolved').map((i) => i.id));
    const fixAvailable = store
      .releaseAwaitingFix(fixable, finishedAt)
      .map((id) => byId.get(id))
      .filter((i): i is NormalizedIssue => Boolean(i));

    return {
      snapshotId,
      trigger,
      startedAt,
      finishedAt,
      durationMs: Date.parse(finishedAt) - Date.parse(startedAt),
      baseline,
      orgs,
      newRepos,
      projects: projects.length,
      issues: issues.length,
      events: countEvents(events),
      alerts,
      alertProjects,
      fixAvailable,
      pruned,
    };
  } catch (error) {
    store.failSnapshot(snapshotId, now().toISOString(), error instanceof Error ? error.message : String(error));
    throw error;
  }
}

function countEvents(events: IssueEvent[]): CollectResult['events'] {
  const out: CollectResult['events'] = { new: 0, reopened: 0, resolved: 0, ignored: 0, unignored: 0, severity_changed: 0, gone: 0 };
  for (const e of events) out[e.type] += 1;
  return out;
}
