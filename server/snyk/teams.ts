/**
 * Alertes Teams via un workflow "Send webhook alerts to a channel" (Power Automate).
 * Les connecteurs Office 365 / Incoming Webhooks ont ete retires en mai 2026 :
 * https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook
 *
 * - Corps attendu : { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: <Adaptive Card> }] }
 * - Limites : 28 Ko par message, 4 requetes / s.
 * - L'URL du workflow contient sa signature (sig=...) : c'est un secret. Elle ne doit apparaitre
 *   ni dans les logs ni dans les erreurs (on n'affiche que l'hote).
 */
import type { NormalizedIssue, NormalizedProject } from './normalize.ts';
import type { FetchLike } from './client.ts';

export const TEAMS_MAX_BYTES = 28 * 1024;
/** Issues detaillees dans une carte ; les suivantes sont resumees ("et N autres"). */
export const TEAMS_MAX_ITEMS = 10;

export type AlertIssue = Pick<
  NormalizedIssue,
  'id' | 'title' | 'severity' | 'projectId' | 'url' | 'packageName' | 'packageVersion' | 'file' | 'line' | 'exploit' | 'fixable' | 'cves'
>;

export interface AlertContext {
  issues: AlertIssue[];
  projects: (Pick<NormalizedProject, 'id' | 'name'> & Partial<Pick<NormalizedProject, 'orgName'>>)[];
  /** URL publique de l'onglet Snyk (APP_PUBLIC_URL + "/#snyk"), si connue. */
  dashboardUrl: string | null;
  collectedAt: string;
  test?: boolean;
  /** fix : issues "en attente d'un correctif" pour lesquelles Snyk propose maintenant une correction. */
  variant?: 'new' | 'fix';
}

type CardElement = Record<string, unknown>;

const SEVERITY_FR: Record<string, string> = { critical: 'Critique', high: 'Haute', medium: 'Moyenne', low: 'Basse', info: 'Info' };
const SEVERITY_COLOR: Record<string, string> = { critical: 'attention', high: 'warning', medium: 'default', low: 'default', info: 'default' };

/** "Front · Web.App:site/package.json" : pole, puis projet Snyk sans le projet Azure. */
function shortProject(name: string, orgName?: string): string {
  const short = name.includes('/') ? name.slice(name.indexOf('/') + 1) : name;
  return orgName ? `${orgName} · ${short}` : short;
}

function where(issue: AlertIssue): string {
  if (issue.packageName) return `${issue.packageName}@${issue.packageVersion ?? '?'}`;
  if (issue.file) return issue.line ? `${issue.file}:${issue.line}` : issue.file;
  return '';
}

/** Texte "markdown Teams" : on neutralise les caracteres de mise en forme venant de Snyk. */
function plain(text: string): string {
  return text.replace(/[*_~`[\]<>]/g, (c) => `\\${c}`);
}

function issueBlock(issue: AlertIssue, projectName: string, orgName?: string): CardElement {
  const facts = [where(issue), shortProject(projectName, orgName), issue.cves.slice(0, 2).join(', '), issue.exploit ? `exploit : ${issue.exploit}` : '', issue.fixable ? 'corrigeable' : '']
    .filter(Boolean)
    .map(plain)
    .join(' · ');
  return {
    type: 'Container',
    separator: true,
    spacing: 'Small',
    selectAction: { type: 'Action.OpenUrl', url: issue.url },
    items: [
      {
        type: 'TextBlock',
        wrap: true,
        text: `**${SEVERITY_FR[issue.severity] ?? issue.severity}** · [${plain(issue.title)}](${issue.url})`,
        color: SEVERITY_COLOR[issue.severity] ?? 'default',
      },
      { type: 'TextBlock', wrap: true, isSubtle: true, spacing: 'None', size: 'Small', text: facts },
    ],
  };
}

export function buildAlertCard(ctx: AlertContext, maxItems: number = TEAMS_MAX_ITEMS): Record<string, unknown> {
  const byId = new Map(ctx.projects.map((p) => [p.id, p]));
  const poles = [...new Set(ctx.issues.map((i) => byId.get(i.projectId)?.orgName).filter((o): o is string => Boolean(o)))].sort();
  const critical = ctx.issues.filter((i) => i.severity === 'critical').length;
  const high = ctx.issues.length - critical;
  const counts = [critical && `${critical} critique${critical > 1 ? 's' : ''}`, high && `${high} haute${high > 1 ? 's' : ''}`].filter(Boolean).join(' et ');
  const plural = ctx.issues.length > 1 ? 's' : '';
  const fix = ctx.variant === 'fix';
  const title = ctx.test
    ? 'Test d’alerte Snyk (Cockpit)'
    : fix
      ? `Snyk : correctif disponible pour ${ctx.issues.length} issue${plural}`
      : `Snyk : ${ctx.issues.length} nouvelle${plural} issue${plural} (${counts})`;
  const shown = ctx.issues.slice(0, Math.max(1, maxItems));
  const rest = ctx.issues.length - shown.length;
  const body: CardElement[] = [
    { type: 'TextBlock', size: 'Large', weight: 'Bolder', wrap: true, text: title, color: ctx.test ? 'default' : fix ? 'good' : 'attention' },
    {
      type: 'TextBlock',
      wrap: true,
      isSubtle: true,
      spacing: 'None',
      text: ctx.test
        ? 'Si tu lis ce message, le lien du workflow Teams fonctionne. Les vraies alertes ne concernent que les nouvelles issues critiques ou hautes des projets runtime.'
        : fix
          ? `Issue${plural} mise${plural} « en attente d’un correctif » dans Cockpit : Snyk propose maintenant une correction. ${plural ? 'Elles sont' : 'Elle est'} de nouveau ouverte${plural} dans l’onglet Snyk.`
          : `${poles.length ? `Pôle${poles.length > 1 ? 's' : ''} ${poles.join(', ')} · ` : ''}projets runtime · collecte du ${new Date(ctx.collectedAt).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' })}`,
    },
    ...shown.map((i) => issueBlock(i, byId.get(i.projectId)?.name ?? i.projectId, byId.get(i.projectId)?.orgName)),
  ];
  if (rest > 0) body.push({ type: 'TextBlock', wrap: true, isSubtle: true, text: `… et ${rest} autre${rest > 1 ? 's' : ''}, à voir dans l’onglet Snyk.` });
  const actions = ctx.dashboardUrl ? [{ type: 'Action.OpenUrl', title: 'Ouvrir l’onglet Snyk', url: ctx.dashboardUrl }] : [];
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          msteams: { width: 'Full' },
          body,
          ...(actions.length ? { actions } : {}),
        },
      },
    ],
  };
}

/** Corps JSON qui tient sous 28 Ko : on reduit le nombre d'issues detaillees si besoin. */
export function buildAlertPayload(ctx: AlertContext): string {
  let limit = TEAMS_MAX_ITEMS;
  for (;;) {
    const payload = JSON.stringify(buildAlertCard(ctx, limit));
    if (Buffer.byteLength(payload) <= TEAMS_MAX_BYTES || limit <= 1) return payload;
    limit = Math.floor(limit / 2);
  }
}

export class TeamsError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'TeamsError';
    this.status = status;
  }
}

/** Hote seul, pour les messages : l'URL complete (avec sig=) est un secret. */
export function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'URL invalide';
  }
}

/** Retire l'URL secrete (et sa query) d'un message d'erreur venant de fetch/undici. */
function redact(message: string, url: string): string {
  let out = message.split(url).join('<TEAMS_WEBHOOK_URL>');
  const sig = /sig=[^&\s]+/gi;
  out = out.replace(sig, 'sig=<masque>');
  return out;
}

/** POST du message ; 2 nouveaux essais sur 429 / 5xx / reseau. */
export async function postToTeams(
  url: string,
  payload: string,
  options: { fetch?: FetchLike; sleep?: (ms: number) => Promise<void>; timeoutMs?: number; retries?: number } = {},
): Promise<number> {
  // Validation sans jamais recopier l'URL (secrete) dans le message.
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new TeamsError('TEAMS_WEBHOOK_URL invalide (URL illisible : verifie qu’elle tient sur une ligne, sans espace)');
  }
  if (parsed.protocol !== 'https:') throw new TeamsError('TEAMS_WEBHOOK_URL doit etre une URL https');
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = options.retries ?? 2;
  let last: TeamsError = new TeamsError('Envoi Teams impossible');
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt) await sleep(1000 * 2 ** (attempt - 1));
    try {
      const res = await doFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
      });
      if (res.ok) return res.status;
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      last = new TeamsError(`Teams (${safeHost(url)}) a repondu HTTP ${res.status}${detail ? ` : ${detail}` : ''}`, res.status);
      if (res.status !== 429 && res.status < 500) throw last;
    } catch (error) {
      if (error instanceof TeamsError && error.status !== undefined && error.status !== 429 && error.status < 500) throw error;
      if (!(error instanceof TeamsError)) last = new TeamsError(`Teams (${safeHost(url)}) injoignable : ${redact(error instanceof Error ? error.message : String(error), url)}`);
    }
  }
  throw last;
}
