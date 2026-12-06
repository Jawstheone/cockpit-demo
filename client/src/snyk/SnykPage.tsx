import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { safeHref } from '../safeUrl';
import { snykApi } from '../api';
import { MaskDialog } from './MaskDialog';
import { PromptDialog } from './PromptDialog';
import { ActivityChart, TrendChart } from './TrendChart';
import {
  CATEGORY_LABEL,
  KIND_LABEL,
  PROJECT_KIND_LABEL,
  SEVERITIES,
  SEVERITY_LABEL,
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
      <div className="segmented segmented--sm" role="group" aria-label="Pôle">
        <button type="button" className={`segmented__item ${!selection.org ? 'is-on' : ''}`} onClick={() => onSelect({ org: null, repo: null })}>
          Tous les pôles
        </button>
        {scope.map((o) => (
          <button
            key={o.slug}
            type="button"
            className={`segmented__item ${selection.org === o.slug ? 'is-on' : ''}`}
            onClick={() => onSelect({ org: o.slug, repo: null })}
            title={`${o.projects} projets Snyk · ${o.openTotal} issues ouvertes`}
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
        <option value="">Tous les repos{selection.org ? ` du pôle` : ''}</option>
        {orgs.flatMap((o) =>
          o.azureProjects.map((a) => (
            <optgroup key={`${o.slug}/${a.name}`} label={selection.org ? a.name || 'Sans projet Azure' : `${o.name} · ${a.name || 'sans projet Azure'}`}>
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

const RANGES: { value: Range; label: string }[] = [
  { value: 30, label: '30 j' },
  { value: 90, label: '90 j' },
  { value: 365, label: '1 an' },
  { value: 730, label: 'Tout' },
];

const STATE_PLURAL: Record<DisplayState, string> = { open: 'Ouvertes', masked: 'Masquées', ignored: 'Ignorées Snyk', resolved: 'Résolues' };

const EVENT_LABEL: Record<EventView['type'], string> = {
  new: 'Nouvelle',
  reopened: 'Réintroduite',
  resolved: 'Résolue',
  ignored: 'Ignorée dans Snyk',
  unignored: 'Plus ignorée',
  severity_changed: 'Sévérité changée',
  gone: 'Disparue',
};

/* ------------------------------ Petits blocs ----------------------------- */

function Count({ severity, value }: { severity: Severity; value: number }) {
  if (!value) return <span className="sev-count sev-count--zero">0</span>;
  return (
    <span className={`sev-count sev-count--${severity}`} title={`${value} ${SEVERITY_LABEL[severity].toLowerCase()}(s)`}>
      {formatNumber(value)}
    </span>
  );
}

function SevBadge({ severity }: { severity: Severity }) {
  return (
    <span className={`sev sev--${severity}`} title={SEVERITY_LABEL[severity]}>
      {SEVERITY_SHORT[severity]}
      <span className="sev__label">{SEVERITY_LABEL[severity]}</span>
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
      <span className="tag tag--ko token-tag" title="Snyk refuse SNYK_CLIENT_ID / SNYK_CLIENT_SECRET : secret révoqué ou remplacé. Nouveau secret dans .env puis redémarrage (README, « Accès Snyk : rotation du secret »).">
        Accès Snyk refusé
      </span>
    ) : (
      <span className="tag tag--ok token-tag" title="Service account OAuth en lecture seule (Group Viewer) : jeton renouvelé automatiquement, secret sans date d’expiration.">
        Accès Snyk : OAuth, sans expiration
      </span>
    );
  }
  const renew = 'Renouvellement : nouveau service account Snyk, puis SNYK_TOKEN et SNYK_TOKEN_EXPIRES_AT dans .env et redémarrage du serveur (README, « Accès Snyk : rotation du secret »). Mieux : passer au service account OAuth du groupe.';
  if (token.rejected) {
    return (
      <span className="tag tag--ko token-tag" title={`Snyk refuse le token (401). ${renew}`}>
        Token Snyk refusé
      </span>
    );
  }
  if (token.problem) {
    return (
      <span className="tag tag--warn token-tag" title={token.problem}>
        Expiration du token illisible
      </span>
    );
  }
  if (!token.expiresAt) {
    return (
      <span className="tag token-tag" title="Ajoute SNYK_TOKEN_EXPIRES_AT=AAAA-MM-JJ dans .env (date d’expiration affichée par Snyk pour le service account), puis redémarre le serveur.">
        Expiration du token : ?
      </span>
    );
  }
  const days = tokenDaysLeft(token.expiresAt);
  const urgent = days <= TOKEN_ALERT_DAYS;
  const label = days < 0 ? 'Token Snyk expiré' : days === 0 ? 'Token Snyk : expire aujourd’hui' : `Token Snyk : ${days} j`;
  return (
    <span className={`tag token-tag ${urgent ? 'tag--ko token-tag--urgent' : ''}`} title={`Expire le ${formatDay(token.expiresAt)}. ${renew}`}>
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
          ? `Première collecte : ${r.projects} projets, ${formatNumber(r.issues)} issues.`
          : `Collecte faite : ${r.events.new} nouvelle(s), ${r.events.reopened} réintroduite(s), ${r.events.resolved} résolue(s)${r.alerts.length ? `, dont ${r.alerts.length} critique(s)/haute(s) runtime` : ''}.`) +
          (r.newRepos.length ? ` ${r.newRepos.length} repo(s) entré(s) dans le périmètre : leurs issues servent de référence (sans alerte).` : ''),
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
      setNotice('Message de test envoyé dans Teams : vérifie le canal.');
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
    return <main className="main">{error ? <div className="banner banner--error">{error}</div> : <p className="empty">Lecture de l’état Snyk…</p>}</main>;
  }

  if (!status.configured) {
    return (
      <main className="main">
        <div className="banner banner--warn">
          <strong>Snyk n’est pas configuré : {status.problem}.</strong>
          <span>
            Ajoute <code>SNYK_CLIENT_ID</code>, <code>SNYK_CLIENT_SECRET</code> et <code>SNYK_GROUP_ID</code> (service account du groupe, Group Viewer) dans <code>.env</code> puis
            redémarre le serveur (voir README, section « Snyk reporting »).
          </span>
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
            · {selection.org ? `pôle ${scope?.find((o) => o.slug === selection.org)?.name ?? selection.org}` : status.token.scope === 'group' ? 'groupe Snyk, tous les pôles' : 'org front'}
            {selection.repo ? ` · ${shortRepo(selection.repo)}` : ''} · région EU
          </span>
        </h2>
        <span className="muted small">
          {status.collecting
            ? 'Collecte en cours…'
            : status.lastSuccess
              ? `Dernière collecte ${relative(status.lastSuccess.finishedAt)} (${formatNumber(status.lastSuccess.issues ?? 0)} issues, ${status.lastSuccess.projects} projets)`
              : 'Aucune collecte réussie'}
          {status.nextRunAt && !status.collecting ? ` · prochaine ${relative(status.nextRunAt)}` : ''}
          {` · toutes les ${status.intervalMinutes / 60} h`}
        </span>
      </div>
      <div className="row-actions row-actions--tight">
        <TokenCountdown token={status.token} />
        <span
          className={`tag ${status.teamsEnabled ? (status.lastAlert?.status === 'failed' ? 'tag--ko' : 'tag--ok') : ''}`}
          title={
            status.teamsEnabled
              ? status.lastAlert
                ? `Dernière alerte : ${status.lastAlert.status}${status.lastAlert.error ? ` (${status.lastAlert.error})` : ''}`
                : 'Aucune alerte envoyée pour l’instant'
              : 'TEAMS_WEBHOOK_URL absent de .env'
          }
        >
          Alertes Teams {status.teamsEnabled ? (status.lastAlert?.status === 'failed' ? 'en échec' : 'actives') : 'inactives'}
        </span>
        {status.teamsEnabled && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={testTeams} disabled={testing}>
            {testing ? 'Envoi…' : 'Tester l’alerte'}
          </button>
        )}
        <button type="button" className="btn btn--sm" onClick={refresh} disabled={refreshing || status.collecting}>
          {refreshing ? 'Collecte…' : '↻ Rafraîchir'}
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
            ? `Le token Snyk a expiré le ${formatDay(status.token.expiresAt!)} : les collectes échouent.`
            : tokenDays === 0
              ? 'Le token Snyk expire aujourd’hui.'
              : `Le token Snyk expire dans ${tokenDays} jour${tokenDays > 1 ? 's' : ''} (${formatDay(status.token.expiresAt!)}).`}
        </strong>
        <span>
          À renouveler : crée un nouveau service account <code>reporting-readonly</code> (Org Collaborator, Access token), remplace <code>SNYK_TOKEN</code> et{' '}
          <code>SNYK_TOKEN_EXPIRES_AT</code> dans <code>.env</code>, redémarre le serveur, puis supprime l’ancien service account. Détail dans le README.
        </span>
      </div>
    ) : null;

  if (!ready) {
    return (
      <main className="main">
        {header}
        {tokenBanner}
        {error && <div className="banner banner--error">{error}</div>}
        {lastFailed && <div className="banner banner--error">Dernière collecte en échec : {last.error}</div>}
        <p className="empty">Pas encore de données : lance une collecte avec « Rafraîchir ».</p>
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
          Dernière collecte en échec ({relative(last.finishedAt)}) : {last.error}. Les chiffres affichés datent de la collecte précédente.
        </div>
      )}
      {notice && <div className="banner banner--info">{notice}</div>}

      {/* Filtres globaux : une seule ligne au-dessus des chiffres et graphiques */}
      <div className="snyk-filters">
        {scope && <ScopePicker scope={scope} selection={selection} onSelect={select} />}
        <div className="segmented segmented--sm" role="group" aria-label="Projets">
          {(
            [
              ['runtime', 'Runtime'],
              ['runtime+tooling', 'Runtime + outillage'],
              ['all', 'Tout (avec exclus)'],
            ] as const
          ).map(([value, label]) => (
            <button key={value} type="button" className={`segmented__item ${prefs.scope === value ? 'is-on' : ''}`} onClick={() => setPrefs({ ...prefs, scope: value })}>
              {label}
            </button>
          ))}
        </div>
        <div className="segmented segmented--sm" role="group" aria-label="Type d’issue">
          {(['all', 'sca', 'code', 'license', 'iac'] as const).map((value) => (
            <button key={value} type="button" className={`segmented__item ${prefs.kind === value ? 'is-on' : ''}`} onClick={() => setPrefs({ ...prefs, kind: value })}>
              {value === 'all' ? 'Tous types' : value === 'sca' ? 'Dépendances' : KIND_LABEL[value]}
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
                {SEVERITY_LABEL[s]}s
              </span>
              <span className="kpi__value">{formatNumber(totals.open[s])}</span>
              <span className="kpi__sub">ouvertes</span>
            </button>
          ))}
          <button type="button" className="kpi" onClick={() => { setFixableOnly(true); focusIssues({ severities: [], state: 'open', project: null }); }}>
            <span className="kpi__label">Corrigeables</span>
            <span className="kpi__value">{formatNumber(totals.fixableOpen)}</span>
            <span className="kpi__sub">sur {formatNumber(totals.openTotal)} ouvertes</span>
          </button>
          <button type="button" className="kpi" onClick={() => focusIssues({ severities: [], state: 'masked', project: null })}>
            <span className="kpi__label">Masquées · ignorées</span>
            <span className="kpi__value">
              {formatNumber(totals.masked)} · {formatNumber(totals.ignored)}
            </span>
            <span className="kpi__sub">ici · dans Snyk</span>
          </button>
        </div>
      )}

      {/* Tendance */}
      <section className="card">
        <header className="card__head">
          <h2>Évolution des issues ouvertes</h2>
          <div className="row-actions row-actions--tight">
            <div className="segmented segmented--sm" role="group" aria-label="Sévérités affichées">
              <button type="button" className={`segmented__item ${!prefs.allSeverities ? 'is-on' : ''}`} onClick={() => setPrefs({ ...prefs, allSeverities: false })}>
                Critiques + hautes
              </button>
              <button type="button" className={`segmented__item ${prefs.allSeverities ? 'is-on' : ''}`} onClick={() => setPrefs({ ...prefs, allSeverities: true })}>
                Toutes
              </button>
            </div>
            <div className="segmented segmented--sm" role="group" aria-label="Période">
              {RANGES.map((r) => (
                <button key={r.value} type="button" className={`segmented__item ${prefs.range === r.value ? 'is-on' : ''}`} onClick={() => setPrefs({ ...prefs, range: r.value })}>
                  {r.label}
                </button>
              ))}
            </div>
          </div>
        </header>
        {!trend ? (
          <p className="empty">Calcul de l’historique…</p>
        ) : (
          <>
            <TrendChart trend={trend} severities={prefs.allSeverities ? SEVERITIES : ['critical', 'high']} />
            <h3 className="small trend__subtitle">Découvertes et résolutions par jour</h3>
            <ActivityChart activity={trend.activity} from={trend.points[0]?.date ?? trend.from.slice(0, 10)} to={today} />
            <details className="small">
              <summary className="muted">Voir les données en tableau</summary>
              <div className="table-wrap">
                <table className="table table--dense">
                  <thead>
                    <tr>
                      <th>Jour</th>
                      {SEVERITIES.map((s) => (
                        <th key={s} className="num">
                          {SEVERITY_LABEL[s]}
                        </th>
                      ))}
                      <th className="num">Ouvertes</th>
                      <th className="num">Ignorées</th>
                      <th className="num">Résolues</th>
                      <th className="num">Nouvelles du jour</th>
                      <th className="num">Résolues du jour</th>
                      <th>Source</th>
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
                        <td className="muted">{p.reconstructed ? 'reconstitué' : 'collecte'}</td>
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
          <h2>{selection.repo ? `Sous-projets de ${shortRepo(selection.repo)}` : 'Par repo'}</h2>
          <span className="muted small">
            Issues ouvertes (hors masquées et ignorées).{' '}
            {selection.repo ? 'Clic sur une ligne : ses issues.' : 'Clic sur un repo : ses sous-projets Snyk.'}
          </span>
          {selection.repo && (
            <span className="row-actions row-actions--tight">
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => setPromptRepo(selection.repo)}
                title="Prompt autonome pour analyser et corriger les issues de ce repo avec Claude Code"
              >
                Prompt Claude
              </button>
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => select({ org: selection.org, repo: null })}>
                ← Tous les repos
              </button>
            </span>
          )}
        </header>
        {!summary ? (
          <p className="empty">Lecture…</p>
        ) : !summary.projects.length ? (
          <p className="empty">Aucun projet Snyk pour ces filtres.</p>
        ) : (
          <div className="table-wrap">
            <table className="table table--dense snyk-projects">
              <thead>
                <tr>
                  <th>{selection.repo ? 'Sous-projet' : 'Repo'}</th>
                  <th>{selection.repo ? 'Analyse' : 'Sous-projets'}</th>
                  {SEVERITIES.map((s) => (
                    <th key={s} className="num" title={SEVERITY_LABEL[s]}>
                      {SEVERITY_SHORT[s]}
                    </th>
                  ))}
                  <th className="num">Total</th>
                  <th className="num" title="Corrigeables par montée de version ou patch">Corrig.</th>
                  <th className="num" title="Masquées ici · ignorées dans Snyk">Masq. · ign.</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {selection.repo
                  ? summary.projects.map((p) => (
                      <tr key={p.id} className={`is-clickable ${projectFilter?.id === p.id ? 'is-selected' : ''}`} onClick={() => focusIssues({ project: p, severities: [], state: 'open' })}>
                        <td>
                          <span className="snyk-projects__name">{p.targetFile || 'Code source'}</span>{' '}
                          {p.category !== 'runtime' && <span className={`tag ${p.category === 'excluded' ? '' : 'tag--warn'}`}>{CATEGORY_LABEL[p.category]}</span>}
                        </td>
                        <td className="muted small">{PROJECT_KIND_LABEL[p.kind]}</td>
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
                          <a className="linkish linkish--inline" href={safeHref(p.url)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title="Ouvrir dans Snyk">
                            Snyk ↗
                          </a>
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
                            title="Prompt de remédiation de ce repo pour Claude Code"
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
            <h2>À traiter en premier</h2>
            <span className="muted small">critiques puis hautes · exploit connu · risque Snyk</span>
          </header>
          {!top ? (
            <p className="empty">Lecture…</p>
          ) : !top.length ? (
            <p className="empty">Aucune issue critique ou haute ouverte. 🎉</p>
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
                    {i.exploit && <span className="tag tag--ko" title="Maturité d’exploit">{i.exploit}</span>}
                    {i.fixable && <span className="tag tag--ok">corrigeable</span>}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>

        {/* Journal */}
        <section className="card">
          <header className="card__head">
            <h2>Changements des 7 derniers jours</h2>
          </header>
          {!events ? (
            <p className="empty">Lecture…</p>
          ) : !events.length ? (
            <p className="empty small">Aucun changement détecté entre les collectes.</p>
          ) : (
            <ul className="snyk-events">
              {events.slice(0, 12).map((e) => (
                <li key={e.id}>
                  <span className={`tag ${e.type === 'resolved' ? 'tag--ok' : e.type === 'new' || e.type === 'reopened' ? 'tag--ko' : ''}`}>{EVENT_LABEL[e.type]}</span>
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
              {events.length > 12 && <li className="muted small">… et {events.length - 12} autre(s)</li>}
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
          <div className="segmented segmented--sm" role="group" aria-label="État">
            {(['open', 'masked', 'ignored', 'resolved'] as DisplayState[]).map((s) => (
              <button key={s} type="button" className={`segmented__item ${stateFilter === s ? 'is-on' : ''}`} onClick={() => setStateFilter(s)}>
                {STATE_PLURAL[s]}
              </button>
            ))}
          </div>
        </header>
        <div className="snyk-issue-filters">
          <input className="input" type="search" placeholder="Rechercher : titre, paquet, fichier, CVE…" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="segmented segmented--sm" role="group" aria-label="Sévérité">
            {SEVERITIES.map((s) => (
              <button
                key={s}
                type="button"
                className={`segmented__item ${sevFilter.includes(s) ? 'is-on' : ''}`}
                onClick={() => setSevFilter(sevFilter.includes(s) ? sevFilter.filter((x) => x !== s) : [...sevFilter, s])}
              >
                {SEVERITY_LABEL[s]}
              </button>
            ))}
          </div>
          <label className="check small">
            <input type="checkbox" checked={fixableOnly} onChange={(e) => setFixableOnly(e.target.checked)} /> Corrigeables seulement
          </label>
          <select className="input snyk-sort" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Tri">
            <option value="priority">Tri : priorité</option>
            <option value="discovered">Tri : découverte récente</option>
            <option value="updated">Tri : mise à jour récente</option>
            <option value="project">Tri : projet</option>
          </select>
          {projectFilter && (
            <span className="chip">
              {shortRepo(projectFilter.repo)} · {projectFilter.targetFile || 'code source'}
              <button type="button" className="chip__x" onClick={() => setProjectFilter(null)} aria-label="Retirer le filtre projet">
                ✕
              </button>
            </span>
          )}
        </div>
        {!page ? (
          <p className="empty">Lecture…</p>
        ) : !page.items.length ? (
          <p className="empty">Aucune issue pour ces filtres.</p>
        ) : (
          <>
            <div className="table-wrap">
              <table className="table table--dense snyk-issues">
                <thead>
                  <tr>
                    <th>Sév.</th>
                    <th>Issue</th>
                    <th>Projet</th>
                    <th>Découverte</th>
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
                          <span className="tag">{KIND_LABEL[i.kind]}</span>
                          <IssueWhere issue={i} />
                          {i.cves.slice(0, 2).map((c) => (
                            <span key={c} className="mono small muted">
                              {c}
                            </span>
                          ))}
                          {i.exploit && <span className="tag tag--ko">{i.exploit}</span>}
                          {i.fixable && <span className="tag tag--ok">corrigeable</span>}
                          {i.displayState === 'ignored' && <span className="tag">ignorée Snyk</span>}
                          {i.mask?.kind === 'awaiting_fix' && <span className="tag tag--warn">⏳ attend un correctif</span>}
                        </span>
                        {i.mask && (
                          <span className="small muted snyk-issues__mask">
                            {i.mask.kind === 'awaiting_fix' ? '⏳ Attend un correctif' : 'Masquée'} ({i.mask.author}) : « {i.mask.reason} »{i.mask.expiresAt ? ` (jusqu’au ${formatDate(i.mask.expiresAt)})` : ''}
                          </span>
                        )}
                      </td>
                      <td className="small snyk-issues__where">
                        {!selection.org && <span className="muted">{i.orgName} · </span>}
                        {shortRepo(i.repo)}
                        <br />
                        <span className="muted">{i.targetFile || 'code source'}</span>
                      </td>
                      <td className="small nowrap" title={`Vue la première fois par l’outil le ${formatDate(i.firstSeenAt)}`}>
                        {formatDate(i.createdAt)}
                        {i.resolvedAt && <span className="muted"><br />résolue {formatDate(i.resolvedAt)}</span>}
                      </td>
                      <td className="num">
                        {i.displayState !== 'resolved' && (
                          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setMasking(i)}>
                            {i.displayState === 'masked' ? 'Démasquer' : 'Masquer'}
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
                {loadingIssues ? 'Lecture…' : `Afficher plus (${formatNumber(page.total - page.items.length)} restantes)`}
              </button>
            )}
          </>
        )}
        <p className="muted small legend">
          « Masquer » ne s’applique qu’ici : l’issue reste ouverte dans Snyk mais sort des compteurs, du top et des alertes. Liens : page du projet dans Snyk, sur l’issue.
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
