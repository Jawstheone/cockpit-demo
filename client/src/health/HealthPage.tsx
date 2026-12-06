import { useCallback, useEffect, useRef, useState } from 'react';
import { safeHref } from '../safeUrl';
import { healthApi } from '../api';
import { ErrorBox, Modal, toError } from '../config/Modal';
import { formatBytes, ServerDialog, ServersBand } from './Servers';
import type { AppLogs, CheckResult, HealthEnv, HealthTargets, RestartJob, RestartPhase, ServerPlan, ServersData } from './types';
import { locale, tr } from '../i18n';

type Target = { env: string; brandKey: string };
type Dialog =
  | { kind: 'cell'; env: string; brandKey: string }
  | { kind: 'logs'; env: string; brandKey: string }
  | { kind: 'restart'; targets: Target[]; onlyKo: boolean; title: string }
  | { kind: 'job' }
  | { kind: 'server'; plan: ServerPlan };

const AUTO_PREF = 'cockpit.health.auto';
const cellKey = (env: string, brandKey: string) => `${env}|${brandKey}`;

function readAuto() {
  try {
    return Number(localStorage.getItem(AUTO_PREF) ?? 0) || 0;
  } catch {
    return 0;
  }
}

const PHASE = (): Record<RestartPhase, { label: string; tone: string }> => ({
  precheck: { label: tr('vérification', 'checking'), tone: '' },
  pending: { label: tr('en attente', 'pending'), tone: '' },
  skipped: { label: tr('déjà UP', 'already up'), tone: 'ok' },
  restarting: { label: tr('redémarrage…', 'restarting…'), tone: 'warn' },
  waiting: { label: tr('attente du 200…', 'waiting for 200…'), tone: 'warn' },
  up: { label: tr('UP', 'up'), tone: 'ok' },
  timeout: { label: tr('toujours KO', 'still down'), tone: 'ko' },
  error: { label: tr('erreur', 'error'), tone: 'ko' },
});

const hostOf = (url: string | null) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, '') : '';
  } catch {
    return '';
  }
};

function seconds(ms: number | null) {
  return ms === null ? '' : `${(ms / 1000).toFixed(1)} s`;
}

export function HealthPage() {
  const [targets, setTargets] = useState<HealthTargets | null>(null);
  const [results, setResults] = useState<Record<string, CheckResult>>({});
  const [checking, setChecking] = useState<string[]>([]);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [auto, setAuto] = useState(readAuto);
  const [job, setJob] = useState<RestartJob | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [servers, setServers] = useState<ServersData | null>(null);
  const [serversError, setServersError] = useState<string | null>(null);
  const [serversLoading, setServersLoading] = useState(false);

  const loadServers = useCallback(async (refresh = false) => {
    setServersLoading(true);
    try {
      setServers(await healthApi.servers(refresh));
      setServersError(null);
    } catch (err) {
      setServersError((err as Error).message);
    } finally {
      setServersLoading(false);
    }
  }, []);

  const envKeys = targets?.environments.map((e) => e.key) ?? [];

  const check = useCallback(async (envs: string[]) => {
    setChecking((c) => [...new Set([...c, ...envs])]);
    try {
      const data = await healthApi.check(envs);
      setResults((all) => {
        const next = { ...all };
        for (const r of data.results) next[cellKey(r.env, r.brandKey)] = r;
        return next;
      });
      setCheckedAt(data.checkedAt);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setChecking((c) => c.filter((e) => !envs.includes(e)));
    }
  }, []);

  const loadTargets = useCallback(async () => {
    try {
      const t = await healthApi.targets();
      setTargets(t);
      return t;
    } catch (err) {
      setError((err as Error).message);
      return null;
    }
  }, []);

  useEffect(() => {
    loadTargets().then((t) => t && check(t.environments.map((e) => e.key)));
    healthApi.job().then((j) => 'id' in j && setJob(j), () => undefined);
  }, [loadTargets, check]);

  // Metriques des serveurs : toutes les 60 s, seulement quand l'onglet est visible.
  const azureOk = !!targets?.azure.ok;
  useEffect(() => {
    if (!azureOk) return;
    loadServers();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') loadServers();
    }, 60_000);
    return () => clearInterval(timer);
  }, [azureOk, loadServers]);

  // Verification automatique.
  useEffect(() => {
    try {
      localStorage.setItem(AUTO_PREF, String(auto));
    } catch {
      /* confort */
    }
    if (!auto || !targets) return;
    const timer = setInterval(() => check(targets.environments.map((e) => e.key)), auto * 60_000);
    return () => clearInterval(timer);
  }, [auto, targets, check]);

  // Suivi du redemarrage en cours, puis reverification des environnements touches.
  useEffect(() => {
    if (job?.state !== 'running') return;
    const timer = setInterval(async () => {
      try {
        const next = await healthApi.job();
        if (!('id' in next)) return;
        setJob(next);
        if (next.state === 'finished') check([...new Set(next.items.map((i) => i.env))]);
      } catch {
        /* on reessaie au tour suivant */
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [job?.state, job?.id, check]);

  if (!targets) {
    return (
      <main className="main">
        {error ? <div className="banner banner--error">{error}</div> : <p className="empty">{tr('Lecture de la configuration…', 'Loading configuration…')}</p>}
      </main>
    );
  }

  const brandName = (key: string) => targets.brands.find((b) => b.key === key)?.name ?? key;
  const envOf = (key: string) => targets.environments.find((e) => e.key === key)!;
  const all = Object.values(results);
  const ko = all.filter((r) => !r.ok);
  const migrated = all.filter((r) => r.migrated);
  const restartingKey = new Map(
    (job?.state === 'running' ? job.items : []).map((i) => [cellKey(i.env, i.brandKey), i.phase]),
  );
  const koOf = (env: HealthEnv) =>
    targets.brands.map((b) => b.key).filter((k) => results[cellKey(env.key, k)] && !results[cellKey(env.key, k)].ok);
  const running = job?.state === 'running';

  return (
    <main className="main">
      {error && <div className="banner banner--error">{error}</div>}
      {!targets.azure.ok && (
        <div className="banner banner--warn">
          {tr('Logs et redémarrage indisponibles :', 'Logs and restart unavailable:')} {targets.azure.error}{' '}
          <button type="button" className="linkish linkish--inline" onClick={loadTargets}>
            {tr('Réessayer', 'Retry')}
          </button>
        </div>
      )}

      {job && (
        <section className={`card ${running ? 'card--pending' : ''}`}>
          <header className="card__head">
            <h2>{running ? tr('Redémarrage en cours', 'Restart in progress') : tr('Dernier redémarrage', 'Last restart')}</h2>
            <div className="row-actions row-actions--tight">
              <button type="button" className="btn btn--sm" onClick={() => setDialog({ kind: 'job' })}>
                {tr('Détail', 'Details')}
              </button>
              {!running && (
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => setJob(null)}>
                  {tr('Masquer', 'Hide')}
                </button>
              )}
            </div>
          </header>
          <JobSummary job={job} brandName={brandName} envLabel={(k) => envOf(k)?.label ?? k} />
        </section>
      )}

      {targets.azure.ok && (
        <ServersBand
          data={servers}
          error={serversError}
          loading={serversLoading}
          onOpen={(plan) => setDialog({ kind: 'server', plan })}
          onRefresh={() => loadServers(true)}
        />
      )}

      <section className="card">
        <header className="card__head">
          <h2>
            {tr('État des sites', 'Site status')}{' '}
            {all.length > 0 && (
              <span className={`tag ${ko.length ? 'tag--ko' : 'tag--ok'}`}>
                {ko.length ? tr(`${ko.length} KO`, `${ko.length} down`) : tr('tout est UP', 'all up')}
              </span>
            )}{' '}
            {migrated.length > 0 && <span className="tag tag--migrated">{migrated.length > 1 ? tr(`${migrated.length} migrés`, `${migrated.length} migrated`) : tr(`${migrated.length} migré`, `${migrated.length} migrated`)}</span>}
          </h2>
          <div className="row-actions row-actions--tight">
            <span className="muted small">
              {checkedAt ? tr(`vérifié à ${new Date(checkedAt).toLocaleTimeString(locale())}`, `checked at ${new Date(checkedAt).toLocaleTimeString(locale())}`) : ''}
              {targets.azure.ok && targets.azure.subscription ? ` · Azure : ${targets.azure.subscription}` : ''}
            </span>
            <select className="input input--inline health-auto" value={auto} onChange={(e) => setAuto(Number(e.target.value))}>
              <option value={0}>{tr('Auto : non', 'Auto: off')}</option>
              <option value={2}>{tr('Auto : 2 min', 'Auto: 2 min')}</option>
              <option value={5}>{tr('Auto : 5 min', 'Auto: 5 min')}</option>
              <option value={15}>{tr('Auto : 15 min', 'Auto: 15 min')}</option>
            </select>
            <button type="button" className="btn btn--primary btn--sm" onClick={() => check(envKeys)} disabled={checking.length > 0}>
              {checking.length ? tr('Vérification…', 'Checking…') : tr('Tout vérifier', 'Check all')}
            </button>
          </div>
        </header>

        <div className="table-wrap">
          <table className="table matrix health-grid">
            <thead>
              <tr>
                <th>Brand</th>
                {targets.environments.map((env) => {
                  const kos = koOf(env);
                  return (
                    <th key={env.key}>
                      <div className="health-head">
                        <span>
                          {env.label} {env.note && <span className="muted matrix__stage">{env.note}</span>}
                        </span>
                        <span className="health-head__actions">
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            title={tr(`Vérifier ${env.label}`, `Check ${env.label}`)}
                            onClick={() => check([env.key])}
                            disabled={checking.includes(env.key)}
                          >
                            ↻
                          </button>
                          {env.allowRestart && kos.length > 0 && targets.azure.ok && (
                            <button
                              type="button"
                              className="btn btn--sm btn--danger"
                              disabled={running}
                              onClick={() =>
                                setDialog({
                                  kind: 'restart',
                                  onlyKo: true,
                                  title: tr(`Redémarrer les KO — ${env.label}`, `Restart down sites — ${env.label}`),
                                  targets: kos.map((brandKey) => ({ env: env.key, brandKey })),
                                })
                              }
                            >
                              {tr(`Redémarrer ${kos.length} KO`, `Restart ${kos.length} down`)}
                            </button>
                          )}
                        </span>
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {targets.brands.map((brand) => (
                <tr key={brand.key}>
                  <th>
                    <span className="brand">
                      <span className="brand__dot" style={{ background: brand.color ?? 'var(--text-muted)' }} />
                      <span className="brand__name">{brand.name}</span>
                    </span>
                  </th>
                  {targets.environments.map((env) => {
                    const r = results[cellKey(env.key, brand.key)];
                    const phase = restartingKey.get(cellKey(env.key, brand.key));
                    const busy = checking.includes(env.key);
                    return (
                      <td key={env.key}>
                        <button
                          type="button"
                          className={`cell hcell ${phase ? 'hcell--busy' : r ? (r.migrated ? 'hcell--migrated' : r.ok ? 'hcell--ok' : 'hcell--ko') : ''} ${busy ? 'is-busy' : ''}`}
                          title={r?.redirectedTo ? tr(`Redirigé vers ${r.redirectedTo}`, `Redirected to ${r.redirectedTo}`) : undefined}
                          onClick={() => setDialog({ kind: 'cell', env: env.key, brandKey: brand.key })}
                        >
                          <span className="hcell__status">
                            {phase ? PHASE()[phase].label : r ? (r.ok ? tr('UP', 'Up') : r.status ? tr(`KO ${r.status}`, `Down ${r.status}`) : tr(`KO ${r.error ?? ''}`, `Down ${r.error ?? ''}`)) : busy ? '…' : '—'}
                          </span>
                          {r && !phase && <span className="muted small">{seconds(r.durationMs)}</span>}
                          {(() => {
                            const usage = servers?.apps.find((a) => a.env === env.key && a.brandKey === brand.key);
                            if (!usage || usage.memBytes === null) return null;
                            const share = Math.min(1, usage.memShare ?? 0);
                            return (
                              <span className="hcell__mem" title={tr(
                                `Mémoire de l'app : ${formatBytes(usage.memBytes)}${usage.memShare !== null ? ` (${Math.round(share * 100)} % du serveur)` : ''}`,
                                `App memory: ${formatBytes(usage.memBytes)}${usage.memShare !== null ? ` (${Math.round(share * 100)}% of the server)` : ''}`,
                              )}>
                                <span className="membar__track">
                                  <span className="membar__fill" style={{ width: `${Math.max(3, share * 100)}%` }} />
                                </span>
                                {formatBytes(usage.memBytes)}
                              </span>
                            );
                          })()}
                          {r && !phase && r.migrated && <span className="hcell__flag">⇢ {tr('Migré', 'Migrated')}</span>}
                          {r && !phase && r.redirectedTo && !r.migrated && (
                            <span className="hcell__flag hcell__flag--redirect">↪ {hostOf(r.redirectedTo)}</span>
                          )}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small legend">
          {tr(
            `Un site est UP s'il répond 200 (redirections suivies, timeout ${targets.mock ? 'simulé' : '30 s'}), avec les en-têtes d'un navigateur, que le CDN exige. Clic sur une case : logs et redémarrage.`,
            `A site is up if it returns 200 (redirects followed, timeout ${targets.mock ? 'simulated' : '30 s'}), with browser headers, as required by the CDN. Click a cell for logs and restart.`,
          )}
        </p>
      </section>

      {dialog?.kind === 'cell' && (
        <CellDialog
          env={envOf(dialog.env)}
          brandName={brandName(dialog.brandKey)}
          brandKey={dialog.brandKey}
          result={results[cellKey(dialog.env, dialog.brandKey)] ?? null}
          azureOk={targets.azure.ok}
          running={running}
          onClose={() => setDialog(null)}
          onCheck={() => check([dialog.env])}
          onLogs={() => setDialog({ kind: 'logs', env: dialog.env, brandKey: dialog.brandKey })}
          onRestart={() =>
            setDialog({
              kind: 'restart',
              onlyKo: false,
              title: tr(`Redémarrer ${brandName(dialog.brandKey)} — ${envOf(dialog.env).label}`, `Restart ${brandName(dialog.brandKey)} — ${envOf(dialog.env).label}`),
              targets: [{ env: dialog.env, brandKey: dialog.brandKey }],
            })
          }
        />
      )}
      {dialog?.kind === 'server' && (
        <ServerDialog
          plan={dialog.plan}
          brandName={brandName}
          envLabel={(k) => envOf(k)?.label ?? k}
          onClose={() => setDialog(null)}
          onLogs={(env, brandKey) => setDialog({ kind: 'logs', env, brandKey })}
        />
      )}
      {dialog?.kind === 'logs' && (
        <LogsDialog env={envOf(dialog.env)} brandKey={dialog.brandKey} brandName={brandName(dialog.brandKey)} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'restart' && (
        <RestartDialog
          title={dialog.title}
          targets={dialog.targets}
          onlyKo={dialog.onlyKo}
          environments={targets.environments}
          brandName={brandName}
          onClose={() => setDialog(null)}
          onStarted={(j) => {
            setJob(j);
            setDialog({ kind: 'job' });
          }}
        />
      )}
      {dialog?.kind === 'job' && job && (
        <Modal
          title={job.state === 'running' ? tr('Redémarrage en cours', 'Restart in progress') : tr('Redémarrage terminé', 'Restart finished')}
          onClose={() => setDialog(null)}
          wide
          footer={
            <button type="button" className="btn btn--primary" onClick={() => setDialog(null)}>
              {tr('Fermer', 'Close')}
            </button>
          }
        >
          <JobSummary job={job} brandName={brandName} envLabel={(k) => envOf(k)?.label ?? k} />
          {job.state === 'running' && (
            <p className="notice-inline">{tr('Tu peux fermer cette fenêtre : le suivi continue en haut de la page.', 'You can close this window: progress stays visible at the top of the page.')}</p>
          )}
        </Modal>
      )}
    </main>
  );
}

function JobSummary({ job, brandName, envLabel }: { job: RestartJob; brandName: (k: string) => string; envLabel: (k: string) => string }) {
  return (
    <div className="table-wrap">
      <table className="table table--dense">
        <thead>
          <tr>
            <th>App</th>
            <th>Web App</th>
            <th>{tr('État', 'Status')}</th>
            <th>{tr('Détail', 'Details')}</th>
          </tr>
        </thead>
        <tbody>
          {job.items.map((i) => (
            <tr key={`${i.env}|${i.brandKey}`}>
              <td>
                {brandName(i.brandKey)} · {envLabel(i.env)}
              </td>
              <td className="mono small">{i.app}</td>
              <td>
                <span className={`tag ${PHASE()[i.phase].tone ? `tag--${PHASE()[i.phase].tone}` : ''}`}>{PHASE()[i.phase].label}</span>
              </td>
              <td className="small muted">
                {i.message ??
                  (i.phase === 'waiting'
                    ? tr(`essai ${i.attempts}${i.lastStatus ? `, dernier HTTP ${i.lastStatus}` : ''}`, `attempt ${i.attempts}${i.lastStatus ? `, last HTTP ${i.lastStatus}` : ''}`)
                    : '')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CellDialog({
  env,
  brandKey,
  brandName,
  result,
  azureOk,
  running,
  onClose,
  onCheck,
  onLogs,
  onRestart,
}: {
  env: HealthEnv;
  brandKey: string;
  brandName: string;
  result: CheckResult | null;
  azureOk: boolean;
  running: boolean;
  onClose: () => void;
  onCheck: () => void;
  onLogs: () => void;
  onRestart: () => void;
}) {
  const app = env.apps.find((a) => a.brandKey === brandKey);
  return (
    <Modal
      title={`${brandName} — ${env.label}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onCheck}>
            {tr('Revérifier', 'Re-check')}
          </button>
          <button type="button" className="btn" onClick={onLogs} disabled={!azureOk || !app?.app}>
            {tr('Voir les logs', 'View logs')}
          </button>
          {env.allowRestart && (
            <button type="button" className="btn btn--danger" onClick={onRestart} disabled={!azureOk || !app?.app || running}>
              {tr('Redémarrer…', 'Restart…')}
            </button>
          )}
        </>
      }
    >
      <dl className="facts">
        <dt>{tr('État', 'Status')}</dt>
        <dd>
          {result ? (
            <span className={`tag ${result.ok ? 'tag--ok' : 'tag--ko'}`}>
              {result.ok ? tr('UP', 'Up') : tr('KO', 'Down')} {result.status ? `HTTP ${result.status}` : (result.error ?? '')}
            </span>
          ) : (
            '—'
          )}
          {result && <span className="muted small"> {seconds(result.durationMs)} · {new Date(result.checkedAt).toLocaleTimeString(locale())}</span>}
        </dd>
        {result?.redirectedTo && (
          <>
            <dt>{result.migrated ? tr('Migré', 'Migrated') : tr('Redirigé', 'Redirected')}</dt>
            <dd>
              {result.migrated && <span className="tag tag--migrated">{tr('Migré vers le site groupe', 'Migrated to the group site')}</span>}{' '}
              <a href={safeHref(result.redirectedTo)} target="_blank" rel="noreferrer" className="mono small">
                {result.redirectedTo}
              </a>
            </dd>
          </>
        )}
        <dt>URL</dt>
        <dd>
          {app?.url ? (
            <a href={safeHref(app.url)} target="_blank" rel="noreferrer" className="mono small">
              {app.url}
            </a>
          ) : (
            tr('non configurée', 'not configured')
          )}
        </dd>
        <dt>Web App</dt>
        <dd className="mono small">
          {app?.app ?? tr('non configurée', 'not configured')}
          {app?.slot && ` · slot ${app.slot}`}
        </dd>
        <dt>{tr('Groupe', 'Resource group')}</dt>
        <dd className="mono small">{env.resourceGroup}</dd>
      </dl>
      {!env.allowRestart && (
        <p className="notice-inline">
          {tr(`Redémarrage désactivé sur ${env.label}`, `Restart disabled on ${env.label}`)} (<code>allowRestart</code> {tr('dans', 'in')} <code>config/brands.json</code>).
        </p>
      )}
      {env.note === 'via CDN' && result && !result.ok && (
        <p className="notice-inline">
          {tr("Compare avec Staging origin : si l'origin est UP, le problème vient du CDN, pas de l'app.", 'Compare with Staging origin: if the origin is up, the problem comes from the CDN, not the app.')}
        </p>
      )}
    </Modal>
  );
}

const ERROR_LINE = /\b(error|exception|fatal|failed|unhandled|ECONNREFUSED|ETIMEDOUT|crash|exited|did not start)\b/i;

function LogsDialog({ env, brandKey, brandName, onClose }: { env: HealthEnv; brandKey: string; brandName: string; onClose: () => void }) {
  const [logs, setLogs] = useState<AppLogs | null>(null);
  const [error, setError] = useState<{ message: string; steps: string[] } | null>(null);
  const [tab, setTab] = useState(0);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [loading, setLoading] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setLogs(await healthApi.logs(env.key, brandKey));
    } catch (err) {
      setError(toError(err));
    } finally {
      setLoading(false);
    }
  }, [env.key, brandKey]);

  useEffect(() => {
    load();
  }, [load]);

  const file = logs?.files[tab] ?? null;
  const lines = file ? (onlyErrors ? file.lines.filter((l) => ERROR_LINE.test(l)) : file.lines) : [];

  useEffect(() => {
    if (preRef.current) preRef.current.scrollTop = preRef.current.scrollHeight;
  }, [file, onlyErrors]);

  return (
    <Modal
      title={`Logs — ${brandName} · ${env.label}`}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={() => file && navigator.clipboard?.writeText(lines.join('\n'))} disabled={!file}>
            {tr('Copier', 'Copy')}
          </button>
          <button type="button" className="btn" onClick={load} disabled={loading}>
            {loading ? tr('Lecture…', 'Loading…') : tr('Recharger', 'Reload')}
          </button>
          <button type="button" className="btn btn--primary" onClick={onClose}>
            {tr('Fermer', 'Close')}
          </button>
        </>
      }
    >
      {!logs && !error && <p className="empty">{tr('Lecture des logs Azure…', 'Loading Azure logs…')}</p>}
      <ErrorBox error={error} />
      {logs && (
        <>
          <p className="muted small">
            <span className="mono">{logs.app}{logs.slot ? ` / ${logs.slot}` : ''}</span> · {logs.resourceGroup} · {tr('état Azure :', 'Azure state:')}{' '}
            <span className={`tag ${logs.state === 'Running' ? 'tag--ok' : 'tag--ko'}`}>{logs.state ?? '?'}</span>
          </p>
          {logs.errors.map((e) => (
            <p key={e} className="warn-inline">
              {e}
            </p>
          ))}
          {logs.files.length > 0 ? (
            <>
              <div className="group-toolbar">
                <div className="segmented segmented--sm">
                  {logs.files.map((f, i) => (
                    <button key={f.name} type="button" className={`segmented__item ${i === tab ? 'is-on' : ''}`} onClick={() => setTab(i)} title={f.name}>
                      {f.kind === 'app' ? 'Application' : f.kind === 'platform' ? tr('Plateforme', 'Platform') : 'Kudu'} ·{' '}
                      {new Date(f.lastUpdated).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                    </button>
                  ))}
                </div>
                <label className="check">
                  <input type="checkbox" checked={onlyErrors} onChange={() => setOnlyErrors((o) => !o)} />
                  {tr('Erreurs seulement', 'Errors only')}
                </label>
              </div>
              {file?.error && <p className="warn-inline">{file.error}</p>}
              <pre ref={preRef} className="logview">
                {lines.length
                  ? lines.map((l, i) => (
                      <span key={i} className={ERROR_LINE.test(l) ? 'logview__err' : undefined}>
                        {l}
                        {'\n'}
                      </span>
                    ))
                  : tr('Aucune ligne.', 'No lines.')}
              </pre>
              <p className="muted small">
                {file?.name} · {lines.length > 1 ? tr(`${lines.length} dernières lignes`, `last ${lines.length} lines`) : tr(`${lines.length} dernière ligne`, `last ${lines.length} line`)}
              </p>
            </>
          ) : (
            <p className="muted">{tr('Aucun fichier de log trouvé.', 'No log files found.')}</p>
          )}
          <h3 className="small">{tr("Journal d'activité Azure (24 h)", 'Azure activity log (24 h)')}</h3>
          {logs.activity.length ? (
            <div className="table-wrap">
              <table className="table table--dense">
                <tbody>
                  {logs.activity.slice(0, 30).map((a, i) => (
                    <tr key={i}>
                      <td className="small muted">{new Date(a.at).toLocaleString(locale())}</td>
                      <td className="small">{a.operation}</td>
                      <td>
                        <span className={`tag ${/succeed/i.test(a.status) ? 'tag--ok' : /fail/i.test(a.status) ? 'tag--ko' : ''}`}>{a.status}</span>
                      </td>
                      <td className="small muted">{a.caller}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted small">{tr('Aucun événement.', 'No events.')}</p>
          )}
        </>
      )}
    </Modal>
  );
}

function RestartDialog({
  title,
  targets,
  onlyKo,
  environments,
  brandName,
  onClose,
  onStarted,
}: {
  title: string;
  targets: Target[];
  onlyKo: boolean;
  environments: HealthEnv[];
  brandName: (k: string) => string;
  onClose: () => void;
  onStarted: (job: RestartJob) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; steps: string[] } | null>(null);
  const preprod = targets.some((t) => t.env === 'preprod');

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      onStarted(await healthApi.restart(targets, onlyKo));
    } catch (err) {
      setError(toError(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            {tr('Annuler', 'Cancel')}
          </button>
          <button type="button" className="btn btn--danger" onClick={start} disabled={busy}>
            {busy ? tr('Envoi…', 'Sending…') : tr('Confirmer le redémarrage', 'Confirm restart')}
          </button>
        </>
      }
    >
      <ul className="plain">
        {targets.map((t) => {
          const env = environments.find((e) => e.key === t.env)!;
          const app = env.apps.find((a) => a.brandKey === t.brandKey);
          return (
            <li key={`${t.env}|${t.brandKey}`}>
              <strong>{brandName(t.brandKey)}</strong> · {env.label} —{' '}
              <span className="mono small">
                {app?.app}
                {app?.slot ? ` / slot ${app.slot}` : ''}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="notice-inline">
        {onlyKo ? tr('Chaque site est revérifié juste avant : ceux qui répondent 200 ne sont pas redémarrés. ', 'Each site is re-checked just before: those returning 200 are not restarted. ') : ''}
        {tr("Le site est indisponible le temps du redémarrage, puis l'outil attend son retour en 200 (3 min maximum).", 'The site is unavailable during the restart, then the tool waits for it to return 200 (3 min max).')}
        {preprod && tr(' En pré-prod, seul le slot redémarre : la production n’est pas touchée.', ' In Pre-prod, only the slot restarts: production is not affected.')}
      </p>
      <ErrorBox error={error} />
    </Modal>
  );
}
