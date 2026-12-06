import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { lang, tr } from '../i18n';
import { safeHref } from '../safeUrl';
import { snykApi } from '../api';
import { MaskDialog } from './MaskDialog';
import { PromptDialog } from './PromptDialog';
import { ActivityChart, TrendChart } from './TrendChart';
import {
  categoryLabel,
  kindLabel,
  projectKindLabel,
  SEVERITIES,
  severityLabel,
  severityPlural,
  SEVERITY_SHORT,
  formatDate,
  formatDay,
  formatNumber,
  relative,
  shortRepo,
} from './format';
import type {
  DisplayState,
  EventView,
  IssueKind,
  IssuePage,
  IssueView,
  OrgScope,
  ProjectCategory,
  ProjectSummary,
  Severity,
  SnykQuery,
  SnykStatus,
  Summary,
  Trend,
} from './types';

/* ------------------------------ Preferences ------------------------------ */

const PREFS_ITEM = 'cockpit.snyk.prefs';
type Scope = 'runtime' | 'runtime+tooling' | 'all';
type Range = 30 | 90 | 365 | 730;
interface Prefs {
  scope: Scope;
  kind: IssueKind | 'all';
  range: Range;
  allSeverities: boolean;
}
const DEFAULT_PREFS: Prefs = { scope: 'runtime+tooling', kind: 'all', range: 90, allSeverities: false };

function readPrefs(): Prefs {
  try {
    return { ...DEFAULT_PREFS, ...(JSON.parse(localStorage.getItem(PREFS_ITEM) ?? '{}') as Partial<Prefs>) };
  } catch {
    return DEFAULT_PREFS;
  }
}

const SCOPE_CATEGORIES: Record<Scope, ProjectCategory[]> = {
  runtime: ['runtime'],
  'runtime+tooling': ['runtime', 'tooling'],
  all: ['runtime', 'tooling', 'excluded'],
};

/* ------------------------- Selection pole / repo ------------------------- */

/** Pole (slug d'org) et repo selectionnes, gardes dans l'URL : "#snyk?org=front&repo=...". */
interface Selection {
  org: string | null;
  repo: string | null;
}

function readSelection(): Selection {
  const params = new URLSearchParams(window.location.hash.split('?')[1] ?? '');
  return { org: params.get('org') || null, repo: params.get('repo') || null };
}

function writeSelection(selection: Selection): void {
  const params = new URLSearchParams();
  if (selection.org) params.set('org', selection.org);
  if (selection.repo) params.set('repo', selection.repo);
  const qs = params.toString();
  // replaceState : pas d'entree d'historique par clic, et pas de hashchange.
  window.history.replaceState(null, '', `#snyk${qs ? `?${qs}` : ''}`);
}

function ScopePicker({ scope, selection, onSelect }: { scope: OrgScope[]; selection: Selection; onSelect: (next: Selection) => void }) {
  const orgs = selection.org ? scope.filter((o) => o.slug === selection.org) : scope;
  return (
    <div className="snyk-scope">
      <div className="segmented segmented--sm" role="group" aria-label={tr('Pôle', 'Team')}>
        <button type="button" className={`segmented__item ${!selection.org ? 'is-on' : ''}`} onClick={() => onSelect({ org: null, repo: null })}>
          {tr('Tous les pôles', 'All teams')}
        </button>
        {scope.map((o) => (
          <button
            key={o.slug}
            type="button"
            className={`segmented__item ${selection.org === o.slug ? 'is-on' : ''}`}
            onClick={() => onSelect({ org: o.slug, repo: null })}
            title={tr(`${o.projects} projets Snyk · ${o.openTotal} issues ouvertes`, `${o.projects} Snyk projects · ${o.openTotal} open issues`)}
          >
            {o.name} <span className="muted">{formatNumber(o.openTotal)}</span>
          </button>
        ))}
      </div>
      <select
        className="input snyk-scope__repo"
        aria-label="Repo"
        value={selection.repo ?? ''}
        onChange={(e) => {
          const repo = e.target.value || null;
          const owner = repo ? scope.find((o) => o.azureProjects.some((a) => a.repos.some((r) => r.repo === repo))) : null;
          onSelect({ org: owner?.slug ?? selection.org, repo });
        }}
      >
        <option value="">{selection.org ? tr('Tous les repos du pôle', 'All repos of the team') : tr('Tous les repos', 'All repos')}</option>
        {orgs.flatMap((o) =>
          o.azureProjects.map((a) => (
            <optgroup key={`${o.slug}/${a.name}`} label={selection.org ? a.name || tr('Sans projet Azure', 'No Azure project') : `${o.name} · ${a.name || tr('sans projet Azure', 'no Azure project')}`}>
              {a.repos.map((r) => (
                <option key={r.repo} value={r.repo}>
                  {r.name} ({formatNumber(r.openTotal)})
                </option>
              ))}
            </optgroup>
          )),
        )}
      </select>
    </div>
  );
}

const ranges = (): { value: Range; label: string }[] => [
  { value: 30, label: tr('30 j', '30 d') },
  { value: 90, label: tr('90 j', '90 d') },
  { value: 365, label: tr('1 an', '1 yr') },
  { value: 730, label: tr('Tout', 'All') },
];

const statePlural = (state: DisplayState): string =>
  ({ open: tr('Ouvertes', 'Open'), masked: tr('Masquées', 'Hidden'), ignored: tr('Ignorées Snyk', 'Ignored in Snyk'), resolved: tr('Résolues', 'Resolved') })[state];

const eventLabel = (type: EventView['type']): string =>
  ({
    new: tr('Nouvelle', 'New'),
    reopened: tr('Réintroduite', 'Reintroduced'),
    resolved: tr('Résolue', 'Resolved'),
    ignored: tr('Ignorée dans Snyk', 'Ignored in Snyk'),
    unignored: tr('Plus ignorée', 'No longer ignored'),
    severity_changed: tr('Sévérité changée', 'Severity changed'),
    gone: tr('Disparue', 'Gone'),
  })[type];

/* ------------------------------ Petits blocs ----------------------------- */

function Count({ severity, value }: { severity: Severity; value: number }) {
  if (!value) return <span className="sev-count sev-count--zero">0</span>;
  return (
    <span className={`sev-count sev-count--${severity}`} title={tr(`${value} ${severityLabel(severity).toLowerCase()}(s)`, `${value} ${severityLabel(severity).toLowerCase()}`)}>
      {formatNumber(value)}
    </span>
  );
}

function SevBadge({ severity }: { severity: Severity }) {
  return (
    <span className={`sev sev--${severity}`} title={severityLabel(severity)}>
      {SEVERITY_SHORT[severity]}
      <span className="sev__label">{severityLabel(severity)}</span>
    </span>
  );
}

function IssueWhere({ issue }: { issue: IssueView }) {
  if (issue.packageName) {
    return (
      <span className="mono small muted">
        {issue.packageName}@{issue.packageVersion}
      </span>
    );
  }
  if (issue.file) {
    return (
      <span className="mono small muted">
        {issue.file}
        {issue.line ? `:${issue.line}` : ''}
      </span>
    );
  }
  return null;
}

/** Jour courant a l'heure de Paris (les jours des tendances sont calcules ainsi cote serveur). */
const PARIS_DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
const parisToday = () => PARIS_DAY.format(new Date());

/** Seuil (jours) a partir duquel le compteur passe au rouge. */
const TOKEN_ALERT_DAYS = 7;

/** Jours restants avant l'expiration du token (jour de Paris) ; 0 = expire aujourd'hui. */
function tokenDaysLeft(expiresAt: string): number {
  return Math.round((Date.parse(`${expiresAt}T12:00:00Z`) - Date.parse(`${parisToday()}T12:00:00Z`)) / 86_400_000);
}

function TokenCountdown({ token }: { token: SnykStatus['token'] }) {
  if (token.mode === 'oauth') {
    return token.rejected ? (
      <span
        className="tag tag--ko token-tag"
        title={tr(
          'Snyk refuse SNYK_CLIENT_ID / SNYK_CLIENT_SECRET : secret révoqué ou remplacé. Nouveau secret dans .env puis redémarrage (README, « Accès Snyk : rotation du secret »).',
          'Snyk rejects SNYK_CLIENT_ID / SNYK_CLIENT_SECRET: secret revoked or replaced. Put a new secret in .env, then restart (README, “Snyk access: secret rotation”).',
        )}
      >
        {tr('Accès Snyk refusé', 'Snyk access denied')}
      </span>
    ) : (
      <span
        className="tag tag--ok token-tag"
        title={tr(
          'Service account OAuth en lecture seule (Group Viewer) : jeton renouvelé automatiquement, secret sans date d’expiration.',
          'Read-only OAuth service account (Group Viewer): token renewed automatically, secret with no expiry date.',
        )}
      >
        {tr('Accès Snyk : OAuth, sans expiration', 'Snyk access: OAuth, no expiry')}
      </span>
    );
  }
  const renew = tr(
    'Renouvellement : nouveau service account Snyk, puis SNYK_TOKEN et SNYK_TOKEN_EXPIRES_AT dans .env et redémarrage du serveur (README, « Accès Snyk : rotation du secret »). Mieux : passer au service account OAuth du groupe.',
    'Renewal: new Snyk service account, then SNYK_TOKEN and SNYK_TOKEN_EXPIRES_AT in .env and a server restart (README, “Snyk access: secret rotation”). Better: switch to the group’s OAuth service account.',
  );
  if (token.rejected) {
    return (
      <span className="tag tag--ko token-tag" title={tr(`Snyk refuse le token (401). ${renew}`, `Snyk rejects the token (401). ${renew}`)}>
        {tr('Token Snyk refusé', 'Snyk token rejected')}
      </span>
    );
  }
  if (token.problem) {
    return (
      <span className="tag tag--warn token-tag" title={token.problem}>
        {tr('Expiration du token illisible', 'Unreadable token expiry')}
      </span>
    );
  }
  if (!token.expiresAt) {
    return (
      <span
        className="tag token-tag"
        title={tr(
          'Ajoute SNYK_TOKEN_EXPIRES_AT=AAAA-MM-JJ dans .env (date d’expiration affichée par Snyk pour le service account), puis redémarre le serveur.',
          'Add SNYK_TOKEN_EXPIRES_AT=YYYY-MM-DD to .env (expiry date shown by Snyk for the service account), then restart the server.',
        )}
      >
        {tr('Expiration du token : ?', 'Token expiry: ?')}
      </span>
    );
  }
  const days = tokenDaysLeft(token.expiresAt);
  const urgent = days <= TOKEN_ALERT_DAYS;
  const label = days < 0 ? tr('Token Snyk expiré', 'Snyk token expired') : days === 0 ? tr('Token Snyk : expire aujourd’hui', 'Snyk token: expires today') : tr(`Token Snyk : ${days} j`, `Snyk token: ${days} d`);
  return (
    <span className={`tag token-tag ${urgent ? 'tag--ko token-tag--urgent' : ''}`} title={tr(`Expire le ${formatDay(token.expiresAt)}. ${renew}`, `Expires on ${formatDay(token.expiresAt)}. ${renew}`)}>
      {label}
    </span>
  );
}

/* --------------------------------- Page ---------------------------------- */

export function SnykPage() {
  const [prefs, setPrefs] = useState<Prefs>(readPrefs);
  const [selection, setSelection] = useState<Selection>(readSelection);
  const [scope, setScope] = useState<OrgScope[] | null>(null);
  const [status, setStatus] = useState<SnykStatus | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [top, setTop] = useState<IssueView[] | null>(null);
  const [trend, setTrend] = useState<Trend | null>(null);
  const [events, setEvents] = useState<EventView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [masking, setMasking] = useState<IssueView | null>(null);
  const [promptRepo, setPromptRepo] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  // Filtres de la liste d'issues
  const [projectFilter, setProjectFilter] = useState<ProjectSummary | null>(null);
  const [sevFilter, setSevFilter] = useState<Severity[]>([]);
  const [stateFilter, setStateFilter] = useState<DisplayState>('open');
  const [fixableOnly, setFixableOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [sort, setSort] = useState<NonNullable<SnykQuery['sort']>>('priority');
  const [page, setPage] = useState<IssuePage | null>(null);
  const [loadingIssues, setLoadingIssues] = useState(false);
  const listRef = useRef<HTMLElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_ITEM, JSON.stringify(prefs));
    } catch {
      /* confort */
    }
  }, [prefs]);

  // Lien colle ou retour arriere : la selection suit l'URL.
  useEffect(() => {
    const onHash = () => window.location.hash.startsWith('#snyk') && setSelection(readSelection());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const select = (next: Selection) => {
    setSelection(next);
    setProjectFilter(null);
    writeSelection(next);
  };

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const kindsQuery = useMemo<SnykQuery>(
    () => ({ category: SCOPE_CATEGORIES[prefs.scope], kind: prefs.kind === 'all' ? undefined : [prefs.kind] }),
    [prefs.scope, prefs.kind],
  );
  const base = useMemo<SnykQuery>(
    () => ({ ...kindsQuery, org: selection.org ? [selection.org] : undefined, repo: selection.repo ? [selection.repo] : undefined }),
    [kindsQuery, selection.org, selection.repo],
  );

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await snykApi.status());
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    loadStatus();
    const timer = setInterval(() => document.visibilityState === 'visible' && loadStatus(), 60_000);
    return () => clearInterval(timer);
  }, [loadStatus]);

  const ready = Boolean(status?.configured && status.lastSuccess);
  const lastSuccessId = status?.lastSuccess?.id;

  // Arbre des poles et repos (selecteurs), sans filtre de pole.
  useEffect(() => {
    if (!ready) return;
    let stale = false;
    snykApi.scope(kindsQuery).then(
      (s) => !stale && setScope(s),
      (err: Error) => !stale && setError(err.message),
    );
    return () => {
      stale = true;
    };
  }, [ready, kindsQuery, lastSuccessId, version]);

  // Synthese, top, journal : a chaque changement de filtre global ou de collecte.
  useEffect(() => {
    if (!ready) return;
    let stale = false;
    Promise.all([snykApi.summary(base), snykApi.top({ ...base, limit: 8 }), snykApi.events({ ...base, days: 7 })]).then(
      ([s, t, e]) => {
        if (stale) return;
        setSummary(s);
        setTop(t);
        setEvents(e);
        setError(null);
      },
      (err: Error) => !stale && setError(err.message),
    );
    return () => {
      stale = true;
    };
  }, [ready, base, lastSuccessId, version]);

  useEffect(() => {
    if (!ready) return;
    let stale = false;
    snykApi.trend({ ...base, days: prefs.range }).then(
      (t) => !stale && setTrend(t),
      (err: Error) => !stale && setError(err.message),
    );
    return () => {
      stale = true;
    };
  }, [ready, base, prefs.range, lastSuccessId]);

  const issueQuery = useMemo<SnykQuery>(
    () => ({
      ...base,
      project: projectFilter ? [projectFilter.id] : undefined,
      severity: sevFilter.length ? sevFilter : undefined,
      state: [stateFilter],
      fixable: fixableOnly ? true : undefined,
      q: debounced || undefined,
      sort,
      limit: 50,
    }),
    [base, projectFilter, sevFilter, stateFilter, fixableOnly, debounced, sort],
  );

  useEffect(() => {
    if (!ready) return;
    let stale = false;
    setLoadingIssues(true);
    snykApi
      .issues(issueQuery)
      .then(
        (p) => !stale && setPage(p),
        (err: Error) => !stale && setError(err.message),
      )
      .finally(() => !stale && setLoadingIssues(false));
    return () => {
      stale = true;
    };
  }, [ready, issueQuery, lastSuccessId, version]);

  // Requete courante de la liste : un "Afficher plus" lance avec d'anciens filtres est ignore.
  const queryRef = useRef(issueQuery);
  queryRef.current = issueQuery;

  const loadMore = async () => {
    if (!page) return;
    const query = issueQuery;
    setLoadingIssues(true);
    try {
      const next = await snykApi.issues({ ...query, offset: page.items.length });
      if (queryRef.current !== query) return;
      setPage((prev) => (prev ? { ...next, items: [...prev.items, ...next.items] } : next));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      if (queryRef.current === query) setLoadingIssues(false);
    }
  };

  const refresh = async () => {
    setRefreshing(true);
    setNotice(null);
    try {
      const r = await snykApi.refresh();
      setNotice(
        (r.baseline
          ? tr(`Première collecte : ${r.projects} projets, ${formatNumber(r.issues)} issues.`, `First collection: ${r.projects} projects, ${formatNumber(r.issues)} issues.`)
          : tr(
              `Collecte faite : ${r.events.new} nouvelle(s), ${r.events.reopened} réintroduite(s), ${r.events.resolved} résolue(s)${r.alerts.length ? `, dont ${r.alerts.length} critique(s)/haute(s) runtime` : ''}.`,
              `Collection done: ${r.events.new} new, ${r.events.reopened} reintroduced, ${r.events.resolved} resolved${r.alerts.length ? `, including ${r.alerts.length} critical/high runtime` : ''}.`,
            )) +
          (r.newRepos.length
            ? tr(
                ` ${r.newRepos.length} repo(s) entré(s) dans le périmètre : leurs issues servent de référence (sans alerte).`,
                ` ${r.newRepos.length} repo(s) entered the scope: their issues serve as a baseline (no alert).`,
              )
            : ''),
      );
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRefreshing(false);
      loadStatus();
    }
  };

  const testTeams = async () => {
    setTesting(true);
    setNotice(null);
    try {
      await snykApi.testTeams();
      setNotice(tr('Message de test envoyé dans Teams : vérifie le canal.', 'Test message sent to Teams: check the channel.'));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setTesting(false);
    }
  };

  const focusIssues = (patch: { project?: ProjectSummary | null; severities?: Severity[]; state?: DisplayState }) => {
    if (patch.project !== undefined) setProjectFilter(patch.project);
    if (patch.severities) setSevFilter(patch.severities);
    if (patch.state) setStateFilter(patch.state);
    listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  /* ------------------------------- Etats vides ----------------------------- */

  if (!status) {
    return <main className="main">{error ? <div className="banner banner--error">{error}</div> : <p className="empty">{tr('Lecture de l’état Snyk…', 'Reading Snyk status…')}</p>}</main>;
  }

  if (!status.configured) {
    return (
      <main className="main">
        <div className="banner banner--warn">
          <strong>
            {tr('Snyk n’est pas configuré :', 'Snyk is not configured:')} {status.problem}.
          </strong>
          {lang() === 'en' ? (
            <span>
              Add <code>SNYK_CLIENT_ID</code>, <code>SNYK_CLIENT_SECRET</code> and <code>SNYK_GROUP_ID</code> (group service account, Group Viewer) to <code>.env</code>, then restart
              the server (see README, “Snyk reporting” section).
            </span>
          ) : (
            <span>
              Ajoute <code>SNYK_CLIENT_ID</code>, <code>SNYK_CLIENT_SECRET</code> et <code>SNYK_GROUP_ID</code> (service account du groupe, Group Viewer) dans <code>.env</code> puis
              redémarre le serveur (voir README, section « Snyk reporting »).
            </span>
          )}
        </div>
      </main>
    );
  }

  const last = status.lastSnapshot;
  const lastFailed = last?.status === 'error';

  /* --------------------------------- Rendu --------------------------------- */

  const header = (
    <section className="card snyk-head">
      <div className="snyk-head__info">
        <h2>
          Snyk{' '}
          <span className="muted small">
            ·{' '}
            {selection.org
              ? `${tr('pôle', 'team')} ${scope?.find((o) => o.slug === selection.org)?.name ?? selection.org}`
              : status.token.scope === 'group'
                ? tr('groupe Snyk, tous les pôles', 'Snyk group, all teams')
                : tr('org front', 'front org')}
            {selection.repo ? ` · ${shortRepo(selection.repo)}` : ''} · {tr('région EU', 'EU region')}
          </span>
        </h2>
        <span className="muted small">
          {status.collecting
            ? tr('Collecte en cours…', 'Collecting…')
            : status.lastSuccess
              ? tr(
                  `Dernière collecte ${relative(status.lastSuccess.finishedAt)} (${formatNumber(status.lastSuccess.issues ?? 0)} issues, ${status.lastSuccess.projects} projets)`,
                  `Last collection ${relative(status.lastSuccess.finishedAt)} (${formatNumber(status.lastSuccess.issues ?? 0)} issues, ${status.lastSuccess.projects} projects)`,
                )
              : tr('Aucune collecte réussie', 'No successful collection')}
          {status.nextRunAt && !status.collecting ? tr(` · prochaine ${relative(status.nextRunAt)}`, ` · next ${relative(status.nextRunAt)}`) : ''}
          {tr(` · toutes les ${status.intervalMinutes / 60} h`, ` · every ${status.intervalMinutes / 60} h`)}
        </span>
      </div>
      <div className="row-actions row-actions--tight">
        <TokenCountdown token={status.token} />
        <span
          className={`tag ${status.teamsEnabled ? (status.lastAlert?.status === 'failed' ? 'tag--ko' : 'tag--ok') : ''}`}
          title={
            status.teamsEnabled
              ? status.lastAlert
                ? `${tr('Dernière alerte :', 'Last alert:')} ${status.lastAlert.status}${status.lastAlert.error ? ` (${status.lastAlert.error})` : ''}`
                : tr('Aucune alerte envoyée pour l’instant', 'No alert sent yet')
              : tr('TEAMS_WEBHOOK_URL absent de .env', 'TEAMS_WEBHOOK_URL missing from .env')
          }
        >
          {status.teamsEnabled
            ? status.lastAlert?.status === 'failed'
              ? tr('Alertes Teams en échec', 'Teams alerts failing')
              : tr('Alertes Teams actives', 'Teams alerts on')
            : tr('Alertes Teams inactives', 'Teams alerts off')}
        </span>
        {status.teamsEnabled && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={testTeams} disabled={testing}>
            {testing ? tr('Envoi…', 'Sending…') : tr('Tester l’alerte', 'Test alert')}
          </button>
        )}
        <button type="button" className="btn btn--sm" onClick={refresh} disabled={refreshing || status.collecting}>
          {refreshing ? tr('Collecte…', 'Collecting…') : tr('↻ Rafraîchir', '↻ Refresh')}
        </button>
      </div>
    </section>
  );

  const tokenDays = status.token.expiresAt ? tokenDaysLeft(status.token.expiresAt) : null;
  const tokenBanner =
    tokenDays !== null && tokenDays <= TOKEN_ALERT_DAYS ? (
      <div className="banner banner--error">
        <strong>
          {tokenDays < 0
            ? tr(`Le token Snyk a expiré le ${formatDay(status.token.expiresAt!)} : les collectes échouent.`, `The Snyk token expired on ${formatDay(status.token.expiresAt!)}: collections fail.`)
            : tokenDays === 0
              ? tr('Le token Snyk expire aujourd’hui.', 'The Snyk token expires today.')
              : tr(
                  `Le token Snyk expire dans ${tokenDays} jour${tokenDays > 1 ? 's' : ''} (${formatDay(status.token.expiresAt!)}).`,
                  `The Snyk token expires in ${tokenDays} day${tokenDays > 1 ? 's' : ''} (${formatDay(status.token.expiresAt!)}).`,
                )}
        </strong>
        {lang() === 'en' ? (
          <span>
            To renew: create a new <code>reporting-readonly</code> service account (Org Collaborator, Access token), replace <code>SNYK_TOKEN</code> and{' '}
            <code>SNYK_TOKEN_EXPIRES_AT</code> in <code>.env</code>, restart the server, then delete the old service account. Details in the README.
          </span>
        ) : (
          <span>
            À renouveler : crée un nouveau service account <code>reporting-readonly</code> (Org Collaborator, Access token), remplace <code>SNYK_TOKEN</code> et{' '}
            <code>SNYK_TOKEN_EXPIRES_AT</code> dans <code>.env</code>, redémarre le serveur, puis supprime l’ancien service account. Détail dans le README.
          </span>
        )}
      </div>
    ) : null;

  if (!ready) {
    return (
      <main className="main">
        {header}
        {tokenBanner}
        {error && <div className="banner banner--error">{error}</div>}
        {lastFailed && <div className="banner banner--error">{tr('Dernière collecte en échec :', 'Last collection failed:')} {last.error}</div>}
        <p className="empty">{tr('Pas encore de données : lance une collecte avec « Rafraîchir ».', 'No data yet: run a collection with “Refresh”.')}</p>
      </main>
    );
  }

  const totals = summary?.totals;
  const repos = summary ? [...new Set(summary.projects.map((p) => p.repo))] : [];
  // Sans repo choisi : une ligne par repo (le pole Devops compte des centaines de sous-projets).
  const repoRows = summary
    ? repos.map((repo) => {
        const rows = summary.projects.filter((p) => p.repo === repo);
        const sum = (pick: (p: ProjectSummary) => number) => rows.reduce((n, p) => n + pick(p), 0);
        return {
          repo,
          orgName: rows[0]?.orgName ?? '',
          orgSlug: rows[0]?.orgSlug ?? '',
          projects: rows.length,
          open: Object.fromEntries(SEVERITIES.map((s) => [s, sum((p) => p.open[s])])) as Record<Severity, number>,
          openTotal: sum((p) => p.openTotal),
          fixableOpen: sum((p) => p.fixableOpen),
          masked: sum((p) => p.masked),
          ignored: sum((p) => p.ignored),
        };
      })
    : [];
  const today = parisToday();
  const activityByDay = new Map((trend?.activity ?? []).map((a) => [a.date, a]));

  return (
    <main className="main">
      {header}
      {tokenBanner}
      {error && <div className="banner banner--error">{error}</div>}
      {lastFailed && (
        <div className="banner banner--error">
          {tr('Dernière collecte en échec', 'Last collection failed')} ({relative(last.finishedAt)}){tr(' :', ':')} {last.error}.{' '}
          {tr('Les chiffres affichés datent de la collecte précédente.', 'The figures shown are from the previous collection.')}
        </div>
      )}
      {notice && <div className="banner banner--info">{notice}</div>}

      {/* Filtres globaux : une seule ligne au-dessus des chiffres et graphiques */}
      <div className="snyk-filters">
        {scope && <ScopePicker scope={scope} selection={selection} onSelect={select} />}
        <div className="segmented segmented--sm" role="group" aria-label={tr('Projets', 'Projects')}>
          {(
            [
              ['runtime', 'Runtime'],
              ['runtime+tooling', tr('Runtime + outillage', 'Runtime + tooling')],
              ['all', tr('Tout (avec exclus)', 'All (incl. excluded)')],
            ] as const
          ).map(([value, label]) => (
            <button key={value} type="button" className={`segmented__item ${prefs.scope === value ? 'is-on' : ''}`} onClick={() => setPrefs({ ...prefs, scope: value })}>
              {label}
            </button>
          ))}
        </div>
        <div className="segmented segmented--sm" role="group" aria-label={tr('Type d’issue', 'Issue type')}>
          {(['all', 'sca', 'code', 'license', 'iac'] as const).map((value) => (
            <button key={value} type="button" className={`segmented__item ${prefs.kind === value ? 'is-on' : ''}`} onClick={() => setPrefs({ ...prefs, kind: value })}>
              {value === 'all' ? tr('Tous types', 'All types') : value === 'sca' ? tr('Dépendances', 'Dependencies') : kindLabel(value)}
            </button>
          ))}
        </div>
      </div>

      {/* Chiffres cles */}
      {totals && (
        <div className="kpis">
          {SEVERITIES.map((s) => (
            <button key={s} type="button" className={`kpi kpi--${s}`} onClick={() => focusIssues({ severities: [s], state: 'open', project: null })}>
              <span className="kpi__label">
                <span className="sev-dot" style={{ background: `var(--sev-${s})` }} />
                {severityPlural(s)}
              </span>
              <span className="kpi__value">{formatNumber(totals.open[s])}</span>
              <span className="kpi__sub">{tr('ouvertes', 'open')}</span>
            </button>
          ))}
          <button type="button" className="kpi" onClick={() => { setFixableOnly(true); focusIssues({ severities: [], state: 'open', project: null }); }}>
            <span className="kpi__label">{tr('Corrigeables', 'Fixable')}</span>
            <span className="kpi__value">{formatNumber(totals.fixableOpen)}</span>
            <span className="kpi__sub">{tr(`sur ${formatNumber(totals.openTotal)} ouvertes`, `of ${formatNumber(totals.openTotal)} open`)}</span>
          </button>
          <button type="button" className="kpi" onClick={() => focusIssues({ severities: [], state: 'masked', project: null })}>
            <span className="kpi__label">{tr('Masquées · ignorées', 'Hidden · ignored')}</span>
            <span className="kpi__value">
              {formatNumber(totals.masked)} · {formatNumber(totals.ignored)}
            </span>
            <span className="kpi__sub">{tr('ici · dans Snyk', 'here · in Snyk')}</span>
          </button>
        </div>
      )}

      {/* Tendance */}
      <section className="card">
        <header className="card__head">
          <h2>{tr('Évolution des issues ouvertes', 'Open issues trend')}</h2>
          <div className="row-actions row-actions--tight">
            <div className="segmented segmented--sm" role="group" aria-label={tr('Sévérités affichées', 'Severities shown')}>
              <button type="button" className={`segmented__item ${!prefs.allSeverities ? 'is-on' : ''}`} onClick={() => setPrefs({ ...prefs, allSeverities: false })}>
                {tr('Critiques + hautes', 'Critical + high')}
              </button>
              <button type="button" className={`segmented__item ${prefs.allSeverities ? 'is-on' : ''}`} onClick={() => setPrefs({ ...prefs, allSeverities: true })}>
                {tr('Toutes', 'All')}
              </button>
            </div>
            <div className="segmented segmented--sm" role="group" aria-label={tr('Période', 'Period')}>
              {ranges().map((r) => (
                <button key={r.value} type="button" className={`segmented__item ${prefs.range === r.value ? 'is-on' : ''}`} onClick={() => setPrefs({ ...prefs, range: r.value })}>
                  {r.label}
                </button>
              ))}
            </div>
          </div>
        </header>
        {!trend ? (
          <p className="empty">{tr('Calcul de l’historique…', 'Computing history…')}</p>
        ) : (
          <>
            <TrendChart trend={trend} severities={prefs.allSeverities ? SEVERITIES : ['critical', 'high']} />
            <h3 className="small trend__subtitle">{tr('Découvertes et résolutions par jour', 'Discovered and resolved per day')}</h3>
            <ActivityChart activity={trend.activity} from={trend.points[0]?.date ?? trend.from.slice(0, 10)} to={today} />
            <details className="small">
              <summary className="muted">{tr('Voir les données en tableau', 'Show data as a table')}</summary>
              <div className="table-wrap">
                <table className="table table--dense">
                  <thead>
                    <tr>
                      <th>{tr('Jour', 'Day')}</th>
                      {SEVERITIES.map((s) => (
                        <th key={s} className="num">
                          {severityLabel(s)}
                        </th>
                      ))}
                      <th className="num">{tr('Ouvertes', 'Open')}</th>
                      <th className="num">{tr('Ignorées', 'Ignored')}</th>
                      <th className="num">{tr('Résolues', 'Resolved')}</th>
                      <th className="num">{tr('Nouvelles du jour', 'New that day')}</th>
                      <th className="num">{tr('Résolues du jour', 'Resolved that day')}</th>
                      <th>{tr('Source', 'Source')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...trend.points].reverse().map((p) => (
                      <tr key={p.date}>
                        <td>{formatDay(p.date)}</td>
                        {SEVERITIES.map((s) => (
                          <td key={s} className="num">
                            {formatNumber(p.open[s])}
                          </td>
                        ))}
                        <td className="num strong">{formatNumber(p.openTotal)}</td>
                        <td className="num">{formatNumber(p.ignored)}</td>
                        <td className="num">{formatNumber(p.resolved)}</td>
                        <td className="num">{formatNumber((activityByDay.get(p.date)?.new ?? 0) + (activityByDay.get(p.date)?.reopened ?? 0))}</td>
                        <td className="num">{formatNumber(activityByDay.get(p.date)?.resolved ?? 0)}</td>
                        <td className="muted">{p.reconstructed ? tr('reconstitué', 'reconstructed') : tr('collecte', 'collection')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        )}
      </section>

      {/* Repos, puis sous-projets du repo choisi */}
      <section className="card">
        <header className="card__head">
          <h2>{selection.repo ? tr(`Sous-projets de ${shortRepo(selection.repo)}`, `Sub-projects of ${shortRepo(selection.repo)}`) : tr('Par repo', 'By repo')}</h2>
          <span className="muted small">
            {tr('Issues ouvertes (hors masquées et ignorées).', 'Open issues (excluding hidden and ignored).')}{' '}
            {selection.repo ? tr('Clic sur une ligne : ses issues.', 'Click a row: its issues.') : tr('Clic sur un repo : ses sous-projets Snyk.', 'Click a repo: its Snyk sub-projects.')}
          </span>
          {selection.repo && (
            <span className="row-actions row-actions--tight">
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => setPromptRepo(selection.repo)}
                title={tr('Prompt autonome pour analyser et corriger les issues de ce repo avec Claude Code', 'Self-contained prompt to analyze and fix this repo’s issues with Claude Code')}
              >
                {tr('Prompt Claude', 'Claude prompt')}
              </button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => select({ org: selection.org, repo: null })}>
                {tr('← Tous les repos', '← All repos')}
              </button>
            </span>
          )}
        </header>
        {!summary ? (
          <p className="empty">{tr('Lecture…', 'Loading…')}</p>
        ) : !summary.projects.length ? (
          <p className="empty">{tr('Aucun projet Snyk pour ces filtres.', 'No Snyk project for these filters.')}</p>
        ) : (
          <div className="table-wrap">
            <table className="table table--dense snyk-projects">
              <thead>
                <tr>
                  <th>{selection.repo ? tr('Sous-projet', 'Sub-project') : 'Repo'}</th>
                  <th>{selection.repo ? tr('Analyse', 'Scan') : tr('Sous-projets', 'Sub-projects')}</th>
                  {SEVERITIES.map((s) => (
                    <th key={s} className="num" title={severityLabel(s)}>
                      {SEVERITY_SHORT[s]}
                    </th>
                  ))}
                  <th className="num">Total</th>
                  <th className="num" title={tr('Corrigeables par montée de version ou patch', 'Fixable by upgrade or patch')}>
                    {tr('Corrig.', 'Fixable')}
                  </th>
                  <th className="num" title={tr('Masquées ici · ignorées dans Snyk', 'Hidden here · ignored in Snyk')}>
                    {tr('Masq. · ign.', 'Hid. · ign.')}
                  </th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {selection.repo
                  ? summary.projects.map((p) => (
                      <tr key={p.id} className={`is-clickable ${projectFilter?.id === p.id ? 'is-selected' : ''}`} onClick={() => focusIssues({ project: p, severities: [], state: 'open' })}>
                        <td>
                          <span className="snyk-projects__name">{p.targetFile || tr('Code source', 'Source code')}</span>{' '}
                          {p.category !== 'runtime' && <span className={`tag ${p.category === 'excluded' ? '' : 'tag--warn'}`}>{categoryLabel(p.category)}</span>}
                        </td>
                        <td className="muted small">{projectKindLabel(p.kind)}</td>
                        {SEVERITIES.map((s) => (
                          <td key={s} className="num">
                            <Count severity={s} value={p.open[s]} />
                          </td>
                        ))}
                        <td className="num strong">{formatNumber(p.openTotal)}</td>
                        <td className="num">{p.fixableOpen ? formatNumber(p.fixableOpen) : <span className="muted">0</span>}</td>
                        <td className="num muted">
                          {p.masked} · {p.ignored}
                        </td>
                        <td className="num">
                          {safeHref(p.url) && (
                            <a className="linkish linkish--inline" href={safeHref(p.url)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title={tr('Ouvrir dans Snyk', 'Open in Snyk')}>
                              Snyk ↗
                            </a>
                          )}
                        </td>
                      </tr>
                    ))
                  : repoRows.map((r) => (
                      <tr key={r.repo} className="is-clickable" onClick={() => select({ org: r.orgSlug || selection.org, repo: r.repo })}>
                        <td>
                          <span className="snyk-projects__name">{shortRepo(r.repo)}</span>{' '}
                          <span className="muted small">
                            {!selection.org && r.orgName ? `${r.orgName} · ` : ''}
                            {r.repo.includes('/') ? r.repo.slice(0, r.repo.indexOf('/')) : ''}
                          </span>
                        </td>
                        <td className="muted small">{formatNumber(r.projects)}</td>
                        {SEVERITIES.map((s) => (
                          <td key={s} className="num">
                            <Count severity={s} value={r.open[s]} />
                          </td>
                        ))}
                        <td className="num strong">{formatNumber(r.openTotal)}</td>
                        <td className="num">{r.fixableOpen ? formatNumber(r.fixableOpen) : <span className="muted">0</span>}</td>
                        <td className="num muted">
                          {r.masked} · {r.ignored}
                        </td>
                        <td className="num">
                          <button
                            type="button"
                            className="linkish linkish--inline"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPromptRepo(r.repo);
                            }}
                            title={tr('Prompt de remédiation de ce repo pour Claude Code', 'Claude Code remediation prompt for this repo')}
                          >
                            Prompt
                          </button>
                        </td>
                      </tr>
                    ))}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={2}>Total</th>
                  {SEVERITIES.map((s) => (
                    <td key={s} className="num strong">
                      {formatNumber(summary.totals.open[s])}
                    </td>
                  ))}
                  <td className="num strong">{formatNumber(summary.totals.openTotal)}</td>
                  <td className="num">{formatNumber(summary.totals.fixableOpen)}</td>
                  <td className="num muted">
                    {summary.totals.masked} · {summary.totals.ignored}
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>

      <div className="snyk-columns">
        {/* Top */}
        <section className="card">
          <header className="card__head">
            <h2>{tr('À traiter en premier', 'Fix first')}</h2>
            <span className="muted small">{tr('critiques puis hautes · exploit connu · risque Snyk', 'critical then high · known exploit · Snyk risk')}</span>
          </header>
          {!top ? (
            <p className="empty">{tr('Lecture…', 'Loading…')}</p>
          ) : !top.length ? (
            <p className="empty">{tr('Aucune issue critique ou haute ouverte. 🎉', 'No open critical or high issue. 🎉')}</p>
          ) : (
            <ol className="snyk-top">
              {top.map((i) => (
                <li key={i.id}>
                  <SevBadge severity={i.severity} />
                  <span className="snyk-top__body">
                    <a href={safeHref(i.url)} target="_blank" rel="noreferrer" className="snyk-top__title">
                      {i.title}
                    </a>
                    <span className="small muted">
                      <IssueWhere issue={i} /> · {shortRepo(i.projectName)}
                    </span>
                  </span>
                  <span className="snyk-top__meta small">
                    {i.exploit && <span className="tag tag--ko" title={tr('Maturité d’exploit', 'Exploit maturity')}>{i.exploit}</span>}
                    {i.fixable && <span className="tag tag--ok">{tr('corrigeable', 'fixable')}</span>}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>

        {/* Journal */}
        <section className="card">
          <header className="card__head">
            <h2>{tr('Changements des 7 derniers jours', 'Changes in the last 7 days')}</h2>
          </header>
          {!events ? (
            <p className="empty">{tr('Lecture…', 'Loading…')}</p>
          ) : !events.length ? (
            <p className="empty small">{tr('Aucun changement détecté entre les collectes.', 'No change detected between collections.')}</p>
          ) : (
            <ul className="snyk-events">
              {events.slice(0, 12).map((e) => (
                <li key={e.id}>
                  <span className={`tag ${e.type === 'resolved' ? 'tag--ok' : e.type === 'new' || e.type === 'reopened' ? 'tag--ko' : ''}`}>{eventLabel(e.type)}</span>
                  {e.severity && <SevBadge severity={e.severity} />}
                  <span className="snyk-events__body">
                    {e.url ? (
                      <a href={safeHref(e.url)} target="_blank" rel="noreferrer">
                        {e.title ?? e.issueId}
                      </a>
                    ) : (
                      (e.title ?? e.issueId)
                    )}
                    <span className="small muted">
                      {' '}
                      · {shortRepo(e.projectName ?? '')} · {relative(e.at)}
                      {e.type === 'severity_changed' && e.from && e.to ? ` · ${e.from} → ${e.to}` : ''}
                    </span>
                  </span>
                </li>
              ))}
              {events.length > 12 && <li className="muted small">{tr(`… et ${events.length - 12} autre(s)`, `… and ${events.length - 12} more`)}</li>}
            </ul>
          )}
        </section>
      </div>

      {/* Liste des issues */}
      <section className="card" ref={listRef}>
        <header className="card__head">
          <h2>
            Issues {page && <span className="muted">· {formatNumber(page.total)}</span>}
          </h2>
          <div className="segmented segmented--sm" role="group" aria-label={tr('État', 'State')}>
            {(['open', 'masked', 'ignored', 'resolved'] as DisplayState[]).map((s) => (
              <button key={s} type="button" className={`segmented__item ${stateFilter === s ? 'is-on' : ''}`} onClick={() => setStateFilter(s)}>
                {statePlural(s)}
              </button>
            ))}
          </div>
        </header>
        <div className="snyk-issue-filters">
          <input className="input" type="search" placeholder={tr('Rechercher : titre, paquet, fichier, CVE…', 'Search: title, package, file, CVE…')} value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="segmented segmented--sm" role="group" aria-label={tr('Sévérité', 'Severity')}>
            {SEVERITIES.map((s) => (
              <button
                key={s}
                type="button"
                className={`segmented__item ${sevFilter.includes(s) ? 'is-on' : ''}`}
                onClick={() => setSevFilter(sevFilter.includes(s) ? sevFilter.filter((x) => x !== s) : [...sevFilter, s])}
              >
                {severityLabel(s)}
              </button>
            ))}
          </div>
          <label className="check small">
            <input type="checkbox" checked={fixableOnly} onChange={(e) => setFixableOnly(e.target.checked)} /> {tr('Corrigeables seulement', 'Fixable only')}
          </label>
          <select className="input snyk-sort" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label={tr('Tri', 'Sort')}>
            <option value="priority">{tr('Tri : priorité', 'Sort: priority')}</option>
            <option value="discovered">{tr('Tri : découverte récente', 'Sort: recently discovered')}</option>
            <option value="updated">{tr('Tri : mise à jour récente', 'Sort: recently updated')}</option>
            <option value="project">{tr('Tri : projet', 'Sort: project')}</option>
          </select>
          {projectFilter && (
            <span className="chip">
              {shortRepo(projectFilter.repo)} · {projectFilter.targetFile || tr('code source', 'source code')}
              <button type="button" className="chip__x" onClick={() => setProjectFilter(null)} aria-label={tr('Retirer le filtre projet', 'Remove project filter')}>
                ✕
              </button>
            </span>
          )}
        </div>
        {!page ? (
          <p className="empty">{tr('Lecture…', 'Loading…')}</p>
        ) : !page.items.length ? (
          <p className="empty">{tr('Aucune issue pour ces filtres.', 'No issues for these filters.')}</p>
        ) : (
          <>
            <div className="table-wrap">
              <table className="table table--dense snyk-issues">
                <thead>
                  <tr>
                    <th>{tr('Sév.', 'Sev.')}</th>
                    <th>Issue</th>
                    <th>{tr('Projet', 'Project')}</th>
                    <th>{tr('Découverte', 'Discovered')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((i) => (
                    <tr key={i.id}>
                      <td>
                        <SevBadge severity={i.severity} />
                      </td>
                      <td>
                        <a href={safeHref(i.url)} target="_blank" rel="noreferrer" className="snyk-issues__title">
                          {i.title}
                        </a>
                        <span className="snyk-issues__meta">
                          <span className="tag">{kindLabel(i.kind)}</span>
                          <IssueWhere issue={i} />
                          {i.cves.slice(0, 2).map((c) => (
                            <span key={c} className="mono small muted">
                              {c}
                            </span>
                          ))}
                          {i.exploit && <span className="tag tag--ko">{i.exploit}</span>}
                          {i.fixable && <span className="tag tag--ok">{tr('corrigeable', 'fixable')}</span>}
                          {i.displayState === 'ignored' && <span className="tag">{tr('ignorée Snyk', 'ignored in Snyk')}</span>}
                          {i.mask?.kind === 'awaiting_fix' && <span className="tag tag--warn">⏳ {tr('attend un correctif', 'awaiting fix')}</span>}
                        </span>
                        {i.mask && (
                          <span className="small muted snyk-issues__mask">
                            {i.mask.kind === 'awaiting_fix' ? tr('⏳ Attend un correctif', '⏳ Awaiting fix') : tr('Masquée', 'Hidden')} ({i.mask.author}){tr(' : « ', ': “')}{i.mask.reason}{tr(' »', '”')}
                            {i.mask.expiresAt ? tr(` (jusqu’au ${formatDate(i.mask.expiresAt)})`, ` (until ${formatDate(i.mask.expiresAt)})`) : ''}
                          </span>
                        )}
                      </td>
                      <td className="small snyk-issues__where">
                        {!selection.org && <span className="muted">{i.orgName} · </span>}
                        {shortRepo(i.repo)}
                        <br />
                        <span className="muted">{i.targetFile || tr('code source', 'source code')}</span>
                      </td>
                      <td className="small nowrap" title={tr(`Vue la première fois par l’outil le ${formatDate(i.firstSeenAt)}`, `First seen by the tool on ${formatDate(i.firstSeenAt)}`)}>
                        {formatDate(i.createdAt)}
                        {i.resolvedAt && <span className="muted"><br />
                            {tr('résolue', 'resolved')} {formatDate(i.resolvedAt)}</span>}
                      </td>
                      <td className="num">
                        {i.displayState !== 'resolved' && (
                          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setMasking(i)}>
                            {i.displayState === 'masked' ? tr('Démasquer', 'Unhide') : tr('Masquer', 'Hide')}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {page.items.length < page.total && (
              <button type="button" className="btn btn--sm snyk-more" onClick={loadMore} disabled={loadingIssues}>
                {loadingIssues
                  ? tr('Lecture…', 'Loading…')
                  : tr(`Afficher plus (${formatNumber(page.total - page.items.length)} restantes)`, `Show more (${formatNumber(page.total - page.items.length)} remaining)`)}
              </button>
            )}
          </>
        )}
        <p className="muted small legend">
          {tr(
            '« Masquer » ne s’applique qu’ici : l’issue reste ouverte dans Snyk mais sort des compteurs, du top et des alertes. Liens : page du projet dans Snyk, sur l’issue.',
            '“Hide” applies here only: the issue stays open in Snyk but leaves the counters, the top list and alerts. Links: the project page in Snyk, on the issue.',
          )}
        </p>
      </section>

      {promptRepo && <PromptDialog repo={promptRepo} onClose={() => setPromptRepo(null)} />}

      {masking && (
        <MaskDialog
          issue={masking}
          onClose={() => setMasking(null)}
          onDone={() => {
            setMasking(null);
            setVersion((v) => v + 1);
          }}
        />
      )}
    </main>
  );
}
