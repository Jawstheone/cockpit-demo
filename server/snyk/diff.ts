/**
 * Evenements entre l'etat connu (derniere collecte) et la collecte courante. Fonction pure.
 *
 * - new              : issue jamais vue
 * - reopened         : resolue -> ouverte (ou ignoree) : reintroduite
 * - resolved         : ouverte ou ignoree -> resolue
 * - ignored          : ouverte -> ignoree dans Snyk
 * - unignored        : ignoree -> ouverte
 * - severity_changed : la severite effective a change
 * - gone             : l'issue n'est plus renvoyee par Snyk (projet supprime ou sorti du perimetre)
 *
 * La toute premiere collecte (baseline) n'emet pas de "new" : on ne veut pas 1 000 alertes.
 * De meme pour les issues d'un repo qui entre dans le perimetre (nouvelle org, repo importe dans
 * Snyk) : `isBaseline` les designe, elles servent de reference.
 */
import type { IssueState, NormalizedIssue } from './normalize.ts';
import type { Severity } from './types.ts';

export type IssueEventType = 'new' | 'reopened' | 'resolved' | 'ignored' | 'unignored' | 'severity_changed' | 'gone';

export interface KnownIssue {
  id: string;
  projectId: string;
  state: IssueState;
  severity: Severity;
  /** Deja marquee "gone" lors d'une collecte precedente. */
  gone: boolean;
}

export interface IssueEvent {
  type: IssueEventType;
  issueId: string;
  projectId: string;
  from: string | null;
  to: string | null;
}

export function diffIssues(
  known: Map<string, KnownIssue>,
  current: NormalizedIssue[],
  options: { baseline: boolean; isBaseline?: (issue: NormalizedIssue) => boolean },
): IssueEvent[] {
  const events: IssueEvent[] = [];
  const seen = new Set<string>();
  for (const issue of current) {
    seen.add(issue.id);
    const before = known.get(issue.id);
    const base = { issueId: issue.id, projectId: issue.projectId };
    if (!before) {
      if (!options.baseline && !options.isBaseline?.(issue)) events.push({ ...base, type: 'new', from: null, to: issue.state });
      continue;
    }
    if (before.gone) {
      // Revenue apres disparition : traitee comme une reapparition si elle est active.
      if (issue.state !== 'resolved') events.push({ ...base, type: 'reopened', from: 'gone', to: issue.state });
    } else if (before.state !== issue.state) {
      events.push({ ...base, type: transition(before.state, issue.state), from: before.state, to: issue.state });
    }
    if (before.severity !== issue.severity) {
      events.push({ ...base, type: 'severity_changed', from: before.severity, to: issue.severity });
    }
  }
  for (const before of known.values()) {
    if (!seen.has(before.id) && !before.gone) {
      events.push({ type: 'gone', issueId: before.id, projectId: before.projectId, from: before.state, to: null });
    }
  }
  return events;
}

function transition(from: IssueState, to: IssueState): IssueEventType {
  if (to === 'resolved') return 'resolved';
  if (from === 'resolved') return 'reopened';
  return to === 'ignored' ? 'ignored' : 'unignored';
}

/** Issues qui meritent une alerte : nouvelles ou reintroduites, actives, critiques ou hautes. */
export function alertableEvents(events: IssueEvent[], issues: Map<string, NormalizedIssue>, isRuntimeProject: (projectId: string) => boolean): NormalizedIssue[] {
  const out: NormalizedIssue[] = [];
  for (const event of events) {
    if (event.type !== 'new' && event.type !== 'reopened') continue;
    const issue = issues.get(event.issueId);
    if (!issue || issue.state !== 'open') continue;
    if (issue.severity !== 'critical' && issue.severity !== 'high') continue;
    if (!isRuntimeProject(issue.projectId)) continue;
    out.push(issue);
  }
  return out;
}
