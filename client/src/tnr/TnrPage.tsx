import { useCallback, useEffect, useState } from 'react';
import { tnrApi } from '../api';
import { safeHref } from '../safeUrl';
import { relative } from '../snyk/format';
import { FailuresDialog } from './FailuresDialog';
import { REASON, RESULT, duration } from './format';
import { RelaunchDialog } from './RelaunchDialog';
import type { HistoryItem, PipelineCard, RelaunchResult, RunView, TestsSummary, TnrOverview } from './types';

const AUTO_REFRESH_MS = 120_000;

/** "mardi 1 décembre · 03:00" */
function bigDate(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} · ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
}

const shortDate = (iso: string) =>
  `${new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} ${new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;

const hour = (iso: string) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

const percent = (rate: number | null) => (rate === null ? '—' : `${(rate * 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} %`);

export function TnrPage() {
  const [data, setData] = useState<TnrOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<{ id: number; label: string } | null>(null);
  const [relaunching, setRelaunching] = useState<PipelineCard | null>(null);
  const [launched, setLaunched] = useState<RelaunchResult | null>(null);

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      setData(await tnrApi.overview(refresh));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => document.visibilityState === 'visible' && void load(), AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  return (
    <main className="main">
      <section className="card tnr-head">
        <div>
          <h2>Tests de non-régression</h2>
          <p className="muted small">
            Dernier run des pipelines Playwright dans Azure DevOps.
            {data?.canRelaunch ? ' « Relancer » lance un nouveau run dans Azure, après confirmation.' : ' Lecture seule.'}
            {data && ` Lu ${relative(data.generatedAt)}.`}
          </p>
        </div>
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => void load(true)} disabled={loading}>
          {loading ? 'Lecture…' : 'Actualiser'}
        </button>
      </section>
      {error && <div className="banner banner--error">{error}</div>}
      {launched && (
        <div className="banner banner--info tnr-launched" role="status">
          <span>
            {launched.label} relancé : run{' '}
            {launched.webUrl ? (
              <a href={safeHref(launched.webUrl)} target="_blank" rel="noreferrer">
                #{launched.buildNumber} ↗
              </a>
            ) : (
              `#${launched.buildNumber}`
            )}{' '}
            en file d’attente{launched.branch ? ` sur ${launched.branch}` : ''}.
          </span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setLaunched(null)} aria-label="Masquer">
            ✕
          </button>
        </div>
      )}
      {!data && !error && <p className="empty">Lecture des pipelines…</p>}
      {data?.pipelines.map((p) => (
        <Card key={p.name} card={p} onErrors={(id) => setOpen({ id, label: p.label })} onRelaunch={data.canRelaunch ? () => setRelaunching(p) : null} />
      ))}
      {open && <FailuresDialog buildId={open.id} label={open.label} onClose={() => setOpen(null)} />}
      {relaunching && (
        <RelaunchDialog
          card={relaunching}
          onClose={() => setRelaunching(null)}
          onDone={(result) => {
            setRelaunching(null);
            setLaunched(result);
            // Le serveur a vide son cache : la carte affiche le run en cours.
            void load();
          }}
        />
      )}
    </main>
  );
}

function Card({ card, onErrors, onRelaunch }: { card: PipelineCard; onErrors: (buildId: number) => void; onRelaunch: (() => void) | null }) {
  const last = card.last;
  const result = RESULT[last?.result ?? 'none'];
  const failedTests = last?.tests?.failed ?? 0;
  const hasErrors = !!last && (last.result !== 'succeeded' || failedTests > 0);
  return (
    <article className={`card tnr-card tnr-card--${result.tone}`}>
      <div className="tnr-card__id">
        <header className="tnr-card__title">
          <h2>{card.label}</h2>
          {last && <span className={`tag tag--${result.tone}`}>{result.label}</span>}
        </header>
        <p className="muted small">
          {card.webUrl ? (
            <a href={safeHref(card.webUrl)} target="_blank" rel="noreferrer">
              {card.name}
            </a>
          ) : (
            card.name
          )}{' '}
          · {card.schedule.description}
        </p>
        {card.error && <p className="banner banner--error small">{card.error}</p>}
        {card.schedule.missed && card.schedule.lastSlotAt && (
          <p className="tnr-alert">⚠ Run planifié de {hour(card.schedule.lastSlotAt)} non lancé</p>
        )}
        {card.running && (
          <p className="tnr-running small">
            <span className="tnr-running__dot" aria-hidden /> Run{' '}
            <a href={safeHref(card.running.webUrl)} target="_blank" rel="noreferrer">
              #{card.running.buildNumber}
            </a>{' '}
            {card.running.startedAt ? `en cours depuis ${relative(card.running.startedAt).replace('il y a ', '')}` : 'en file d’attente'}
          </p>
        )}
        {last ? <When run={last} stale={card.schedule.missed} /> : !card.error && <p className="empty">Aucun run terminé.</p>}
        {(last || (onRelaunch && card.definitionId)) && (
          <div className="row-actions tnr-card__actions">
            {last && hasErrors && (
              <button type="button" className="btn btn--sm" onClick={() => onErrors(last.id)}>
                Voir les erreurs{failedTests ? ` (${failedTests})` : ''}
              </button>
            )}
            {onRelaunch && card.definitionId && !card.running && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={onRelaunch}>
                Relancer
              </button>
            )}
            {last && (
              <a className="btn btn--ghost btn--sm" href={safeHref(last.testsUrl ?? last.webUrl)} target="_blank" rel="noreferrer">
                Ouvrir dans Azure ↗
              </a>
            )}
          </div>
        )}
      </div>
      <div className="tnr-card__data">
        {last?.tests ? <Stats tests={last.tests} /> : last && <p className="muted small">Aucun résultat de test publié pour ce run.</p>}
        {last?.tests && last.tests.jobs.length > 1 && <Jobs tests={last.tests} />}
        {card.history.length > 0 && <History items={card.history} />}
        {last && <Failing card={card} />}
      </div>
    </article>
  );
}

function When({ run, stale }: { run: RunView; stale: boolean }) {
  const started = run.startedAt ?? run.queuedAt;
  const buildMs = run.finishedAt && run.startedAt ? Date.parse(run.finishedAt) - Date.parse(run.startedAt) : null;
  return (
    <div className="tnr-when">
      <time className={`tnr-when__date ${stale ? 'tnr-when__date--stale' : ''}`} dateTime={started}>
        {bigDate(started)}
      </time>
      <span className="muted small">
        {run.finishedAt ? `terminé ${relative(run.finishedAt)}` : 'non terminé'} · pipeline {duration(buildMs)}
      </span>
      <span className="small tnr-when__commit">
        <span className="mono">#{run.buildNumber}</span> · {REASON[run.reason] ?? run.reason} · <span className="mono">{run.branch}</span>
        {run.commit && (
          <>
            {' '}
            · <span title={run.commit.sha}>« {run.commit.message || run.commit.sha.slice(0, 8)} »</span>
            {run.commit.author && <span className="muted"> {run.commit.author}</span>}
          </>
        )}
      </span>
    </div>
  );
}

function Stats({ tests }: { tests: TestsSummary }) {
  const delta = tests.durationMs !== null && tests.previousDurationMs !== null ? tests.durationMs - tests.previousDurationMs : null;
  return (
    <div className="tnr-stats">
      <div className="tnr-stat">
        <span className="tnr-stat__value">{tests.total}</span>
        <span className="tnr-stat__label">tests</span>
      </div>
      <div className="tnr-donut">
        <Donut tests={tests} />
        <ul className="tnr-legend small">
          <li>
            <span className="tnr-legend__n">{tests.passed}</span>
            <span className="tnr-swatch tnr-swatch--passed" aria-hidden /> Réussis
          </li>
          <li>
            <span className="tnr-legend__n">{tests.failed}</span>
            <span className="tnr-swatch tnr-swatch--failed" aria-hidden /> En échec
          </li>
          <li>
            <span className="tnr-legend__n">{tests.others}</span>
            <span className="tnr-swatch tnr-swatch--others" aria-hidden /> Autres
          </li>
        </ul>
      </div>
      <div className="tnr-stat">
        <span className="tnr-stat__value">{percent(tests.passRate)}</span>
        <span className="tnr-stat__label">réussite</span>
      </div>
      <div className="tnr-stat" title="Du début du premier job de tests à la fin du dernier">
        <span className="tnr-stat__value">{duration(tests.durationMs)}</span>
        <span className="tnr-stat__label">durée des tests</span>
        {delta !== null && Math.abs(delta) >= 1000 && (
          <span className={`small tnr-delta tnr-delta--${delta < 0 ? 'faster' : 'slower'}`}>
            {delta < 0 ? '↓' : '↑'} {duration(Math.abs(delta))} vs précédent
          </span>
        )}
      </div>
    </div>
  );
}

/** Anneau Reussis / En echec / Autres, 2 px d'ecart entre segments. */
function Donut({ tests }: { tests: TestsSummary }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const parts = [
    { key: 'passed', n: tests.passed },
    { key: 'failed', n: tests.failed },
    { key: 'others', n: tests.others },
  ].filter((p) => p.n > 0);
  const gap = parts.length > 1 ? 2 : 0;
  let offset = 0;
  return (
    <svg className="tnr-ring" viewBox="0 0 64 64" role="img" aria-label={`${tests.passed} réussis, ${tests.failed} en échec, ${tests.others} autres`}>
      <circle cx="32" cy="32" r={r} className="tnr-ring__track" />
      {tests.total > 0 &&
        parts.map((p) => {
          const len = (p.n / tests.total) * c;
          const el = (
            <circle
              key={p.key}
              cx="32"
              cy="32"
              r={r}
              className={`tnr-ring__seg tnr-ring__seg--${p.key}`}
              strokeDasharray={`${Math.max(0, len - gap)} ${c}`}
              strokeDashoffset={-offset}
            />
          );
          offset += len;
          return el;
        })}
    </svg>
  );
}

function Jobs({ tests }: { tests: TestsSummary }) {
  return (
    <table className="table table--dense tnr-jobs">
      <thead>
        <tr>
          <th>Job</th>
          <th className="num">Réussis</th>
          <th className="num">En échec</th>
          <th className="num">Autres</th>
        </tr>
      </thead>
      <tbody>
        {tests.jobs.map((j) => (
          <tr key={j.name}>
            <td>
              {j.webUrl ? (
                <a href={safeHref(j.webUrl)} target="_blank" rel="noreferrer">
                  {j.name}
                </a>
              ) : (
                j.name
              )}
            </td>
            <td className="num">{j.passed}</td>
            <td className={`num ${j.failed ? 'ko strong' : 'muted'}`}>{j.failed}</td>
            <td className="num muted">{j.others}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function History({ items }: { items: HistoryItem[] }) {
  return (
    <div className="tnr-history">
      <span className="muted small">{items.length} derniers runs</span>
      <ol className="tnr-history__list">
        {[...items].reverse().map((h) => {
          const r = RESULT[h.result];
          const tests = h.tests ? ` · ${h.tests.failed} échec(s) sur ${h.tests.total}` : '';
          return (
            <li key={h.id}>
              <a
                className={`tnr-pill tnr-pill--${r.tone}`}
                href={safeHref(h.webUrl)}
                target="_blank"
                rel="noreferrer"
                title={`#${h.buildNumber} · ${r.label}${tests}${h.finishedAt ? ` · ${shortDate(h.finishedAt)}` : ''}`}
                aria-label={`Run ${h.buildNumber} : ${r.label}${tests}`}
              />
            </li>
          );
        })}
      </ol>
      <span className="muted small">→ plus récent</span>
    </div>
  );
}

function Failing({ card }: { card: PipelineCard }) {
  const { tests, days, builds } = card.failing;
  if (!tests.length) return <p className="muted small">Aucun test en échec sur {days} jours.</p>;
  return (
    <details className="tnr-failing">
      <summary className="small">
        <strong>{tests.length}</strong> test{tests.length > 1 ? 's' : ''} en échec distinct{tests.length > 1 ? 's' : ''} sur {days} jours ({builds} run{builds > 1 ? 's' : ''} touché{builds > 1 ? 's' : ''})
      </summary>
      <table className="table table--dense">
        <thead>
          <tr>
            <th>Test</th>
            <th className="num">Échecs</th>
          </tr>
        </thead>
        <tbody>
          {tests.map((t) => (
            <tr key={t.name}>
              <td className="tnr-wrap" title={t.name}>
                {t.title}
                <span className="muted small tnr-failing__meta">
                  {t.jobs.join(', ')} · dernier échec {shortDate(t.lastFailedAt)}
                  {t.lastBuildNumber && ` (#${t.lastBuildNumber})`}
                </span>
              </td>
              <td className="num strong">{t.failures}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
