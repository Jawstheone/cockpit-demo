/**
 * Alertes Teams apres chaque collecte : nouvelles (ou reintroduites) issues critiques / hautes,
 * ouvertes, non masquees, sur un projet runtime (calculees par collect.ts).
 *
 * Les alertes passent par une file en base : si Teams est injoignable, elles sont retentees aux
 * collectes suivantes (3 essais). Au moment de l'envoi on reverifie l'etat de chaque issue :
 * une issue resolue ou masquee entre-temps n'est plus signalee.
 */
import type { CollectResult } from './collect.ts';
import type { AlertRow, SnykStore, StoredIssue } from './store.ts';
import { buildAlertPayload, postToTeams } from './teams.ts';

export interface NotifyOutcome {
  sent: number;
  failed: number;
  dropped: number;
  error: string | null;
}

type Post = (url: string, payload: string) => Promise<number>;
type Logger = Pick<Console, 'log' | 'error'>;

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1 };

export class AlertNotifier {
  readonly #store: SnykStore;
  readonly #teamsUrl: string | null;
  readonly #dashboardUrl: string | null;
  readonly #maxAttempts: number;
  readonly #post: Post;
  readonly #logger: Logger;
  /** Envois executes l'un apres l'autre dans ce processus. */
  #chain: Promise<unknown> = Promise.resolve();

  constructor(options: { store: SnykStore; teamsUrl: string | null; dashboardUrl: string | null; maxAttempts?: number; post?: Post; logger?: Logger }) {
    this.#store = options.store;
    this.#teamsUrl = options.teamsUrl?.trim() || null;
    this.#dashboardUrl = options.dashboardUrl;
    this.#maxAttempts = options.maxAttempts ?? 3;
    this.#post = options.post ?? ((url, payload) => postToTeams(url, payload));
    this.#logger = options.logger ?? console;
  }

  get enabled(): boolean {
    return this.#teamsUrl !== null;
  }

  /** A brancher sur SnykService.onCollected. */
  async handle(result: Pick<CollectResult, 'alerts' | 'snapshotId' | 'finishedAt'> & { fixAvailable?: CollectResult['fixAvailable'] }): Promise<NotifyOutcome> {
    if (result.alerts.length) {
      this.#store.enqueueAlerts(result.alerts.map((a) => a.id), result.snapshotId, result.finishedAt, this.#maxAttempts);
    }
    if (result.fixAvailable?.length) {
      this.#store.enqueueAlerts(result.fixAvailable.map((a) => a.id), result.snapshotId, result.finishedAt, this.#maxAttempts, 'fix_available');
    }
    return this.flush(result.finishedAt);
  }

  /** Envoie les alertes dues. Serialise : un envoi attend la fin du precedent. */
  flush(now: string): Promise<NotifyOutcome> {
    const run = this.#chain.then(() => this.#flush(now));
    this.#chain = run.catch(() => undefined);
    return run;
  }

  async #flush(now: string): Promise<NotifyOutcome> {
    const outcome: NotifyOutcome = { sent: 0, failed: 0, dropped: 0, error: null };
    // Reservation atomique en base : un autre processus (CLI) ne prendra pas les memes lignes.
    const due = this.#store.claimAlerts(this.#maxAttempts, now);
    if (!due.length) return outcome;
    if (!this.#teamsUrl) {
      // Pas de canal configure : on ne garde pas un stock qui partirait d'un coup plus tard.
      this.#store.markAlerts(due.map((a) => a.id), { status: 'dropped', at: now, error: 'TEAMS_WEBHOOK_URL non defini' });
      outcome.dropped = due.length;
      return outcome;
    }

    const issues = new Map(this.#store.issues().map((i) => [i.id, i]));
    const masks = this.#store.activeMasks(now);
    const projects = this.#store.projects();
    const runtime = new Set(projects.filter((p) => p.category === 'runtime').map((p) => p.id));
    const groups: { variant: 'new' | 'fix'; rows: AlertRow[]; keep: (issue: StoredIssue) => boolean; dropReason: string }[] = [
      {
        variant: 'new',
        rows: due.filter((a) => a.kind !== 'fix_available'),
        keep: (issue) => issue.state === 'open' && !masks.has(issue.id) && runtime.has(issue.projectId) && issue.severity in SEVERITY_RANK,
        dropReason: 'Issue resolue, masquee ou sortie du perimetre avant envoi',
      },
      {
        // Issue suivie explicitement ("en attente d'un correctif") : signalee quelle que soit sa severite.
        variant: 'fix',
        rows: due.filter((a) => a.kind === 'fix_available'),
        keep: (issue) => issue.state !== 'resolved',
        dropReason: 'Issue resolue avant envoi',
      },
    ];
    for (const group of groups) {
      if (!group.rows.length) continue;
      const current: { alertId: number; issue: StoredIssue }[] = [];
      const stale: number[] = [];
      for (const alert of group.rows) {
        const issue = issues.get(alert.issueId);
        if (issue && group.keep(issue)) current.push({ alertId: alert.id, issue });
        else stale.push(alert.id);
      }
      this.#store.markAlerts(stale, { status: 'dropped', at: now, error: group.dropReason });
      outcome.dropped += stale.length;
      if (!current.length) continue;
      current.sort((x, y) => (SEVERITY_RANK[x.issue.severity] ?? 9) - (SEVERITY_RANK[y.issue.severity] ?? 9) || (y.issue.riskScore ?? 0) - (x.issue.riskScore ?? 0));
      const payload = buildAlertPayload({ issues: current.map((c) => c.issue), projects, dashboardUrl: this.#dashboardUrl, collectedAt: now, variant: group.variant });
      const ids = current.map((c) => c.alertId);
      try {
        await this.#post(this.#teamsUrl, payload);
        this.#store.markAlerts(ids, { status: 'sent', at: now });
        outcome.sent += ids.length;
        this.#logger.log(`  [snyk] alerte Teams envoyee (${group.variant === 'fix' ? 'correctif disponible' : 'nouvelles issues'}) : ${ids.length} issue(s)`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.#store.markAlerts(ids, { status: 'failed', at: now, error: message });
        outcome.failed += ids.length;
        outcome.error = message;
        this.#logger.error(`  [snyk] alerte Teams en echec (nouvel essai a la prochaine collecte) : ${message}`);
      }
    }
    return outcome;
  }

  /** Message de test, pour valider le lien du workflow depuis l'interface. */
  async test(now: string): Promise<{ ok: true }> {
    if (!this.#teamsUrl) throw new Error('TEAMS_WEBHOOK_URL non defini dans .env');
    const sample = this.#store
      .issues()
      .filter((i) => i.state === 'open' && i.severity === 'critical')
      .slice(0, 1);
    await this.#post(this.#teamsUrl, buildAlertPayload({ issues: sample, projects: this.#store.projects(), dashboardUrl: this.#dashboardUrl, collectedAt: now, test: true }));
    return { ok: true };
  }
}
