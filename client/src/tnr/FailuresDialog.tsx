import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { tnrApi } from '../api';
import { PromptDialog } from '../components/PromptDialog';
import { Modal } from '../config/Modal';
import { safeHref } from '../safeUrl';
import { RESULT, STEP_RESULT, duration } from './format';
import type { FailedTestView, LogView, RunFailures, RunScreenshots, Screenshot, StepView } from './types';

const day = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
const lower = (s: string) => s.toLowerCase();

/**
 * Rattache chaque capture a son test : le fichier porte le nom de la methode de test
 * ("Login_Ok.png" pour "Playwright.Tests.Tests.Login_Ok"), et l'artefact le nom du job.
 * Les captures sans test en echec correspondant sont rendues a part.
 */
function matchShots(tests: FailedTestView[], shots: Screenshot[]): { byTest: Screenshot[][]; others: Screenshot[] } {
  const used = new Set<Screenshot>();
  const byTest = tests.map((t) => {
    const names = new Set([lower(t.name.split('.').pop() ?? t.name), lower(t.title)]);
    const candidates = shots.filter((s) => names.has(lower(s.test)));
    const sameJob = candidates.filter((s) => s.job !== null && lower(s.job) === lower(t.job));
    const picked = sameJob.length ? sameJob : candidates.filter((s) => !used.has(s));
    picked.forEach((s) => used.add(s));
    return picked;
  });
  return { byTest, others: shots.filter((s) => !used.has(s)) };
}

/** Tests en echec et etapes en erreur d'un run, avec la fin des logs et le log complet a la demande. */
export function FailuresDialog({ buildId, label, onClose }: { buildId: number; label: string; onClose: () => void }) {
  const [data, setData] = useState<RunFailures | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shots, setShots] = useState<RunScreenshots | null>(null);
  const [shotsError, setShotsError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<Screenshot | null>(null);
  const [prompting, setPrompting] = useState<FailedTestView | null>(null);

  useEffect(() => {
    let alive = true;
    tnrApi
      .failures(buildId)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    // Les captures arrivent a part : il faut telecharger les artefacts, le reste s'affiche sans attendre.
    tnrApi
      .screenshots(buildId)
      .then((d) => alive && setShots(d))
      .catch((e) => alive && setShotsError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [buildId]);

  const matched = useMemo(() => matchShots(data?.tests ?? [], shots?.shots ?? []), [data, shots]);
  // Ordre de la visionneuse : celui de la page (captures des tests, puis les autres).
  const ordered = useMemo(() => [...matched.byTest.flat(), ...matched.others], [matched]);
  const shotLabel = useCallback((s: Screenshot) => `${s.job ? `${s.job} · ` : ''}${s.test}`, []);

  const result = data ? RESULT[data.build.result] : null;
  return (
    <>
      <Modal
        title={data ? `${label} · run #${data.build.buildNumber}` : `${label} · erreurs`}
        // Echap ferme d'abord le prompt ouvert par-dessus, pas ce dialogue.
        onClose={prompting ? () => undefined : onClose}
      wide
      footer={
        data?.build.webUrl && (
          <a className="btn btn--ghost btn--sm" href={safeHref(data.build.webUrl)} target="_blank" rel="noreferrer">
            Ouvrir le run dans Azure ↗
          </a>
        )
      }
    >
      {error && <div className="banner banner--error">{error}</div>}
      {!data && !error && <p className="empty">Lecture du run…</p>}
      {data && result && (
        <div className="tnr-failures">
          <p className="small">
            <span className={`tag tag--${result.tone}`}>{result.label}</span>{' '}
            {data.build.finishedAt && <span className="muted">terminé le {new Date(data.build.finishedAt).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })}</span>}
          </p>

          <section>
            <h3>Tests en échec ({data.tests.length + data.testsTruncated})</h3>
            {!shots && !shotsError && data.tests.length > 0 && <p className="muted small tnr-shots-status">Chargement des captures d’écran…</p>}
            {shotsError && <p className="banner banner--error small">Captures d’écran indisponibles : {shotsError}</p>}
            {data.tests.length === 0 && <p className="muted small">Aucun test en échec : le run est rouge pour une autre raison, voir les étapes.</p>}
            {data.tests.map((t, i) => (
              <article key={`${t.job}-${t.name}`} className="tnr-test">
                <header className="tnr-test__head">
                  <span className="tag">{t.job}</span>
                  {t.webUrl ? (
                    <a className="strong" href={safeHref(t.webUrl)} target="_blank" rel="noreferrer" title={t.name}>
                      {t.title}
                    </a>
                  ) : (
                    <span className="strong">{t.title}</span>
                  )}
                  <span className="muted small">
                    {duration(t.durationMs)}
                    {t.failingSince && ` · en échec depuis le ${day(t.failingSince.date)}${t.failingSince.buildNumber ? ` (#${t.failingSince.buildNumber})` : ''}`}
                  </span>
                  <button type="button" className="btn btn--ghost btn--sm tnr-test__prompt" onClick={() => setPrompting(t)} title="Prompt pour diagnostiquer ce test avec Claude Code">
                    Prompt Claude
                  </button>
                </header>
                {t.error && <pre className="tnr-pre tnr-pre--error">{t.error}</pre>}
                {(matched.byTest[i] ?? []).length > 0 && <Thumbs buildId={data.build.id} shots={matched.byTest[i] ?? []} label={() => t.title} onOpen={setViewing} />}
                {t.stack && (
                  <details>
                    <summary className="small muted">Pile d’appels</summary>
                    <pre className="tnr-pre">{t.stack}</pre>
                  </details>
                )}
              </article>
            ))}
            {data.testsTruncated > 0 && <p className="muted small">… et {data.testsTruncated} autre(s), dans l’onglet Tests du run Azure.</p>}
          </section>

          {data.steps.length > 0 && (
            <section>
              <h3>Étapes en erreur ou à surveiller</h3>
              {data.steps.map((s) => (
                <Step key={s.id} step={s} buildId={data.build.id} />
              ))}
            </section>
          )}

          {shots && (matched.others.length > 0 || shots.problems.length > 0) && (
            <section>
              <h3>{data.tests.length ? 'Autres captures' : 'Captures d’écran'}</h3>
              {matched.others.length > 0 && <Thumbs buildId={data.build.id} shots={matched.others} label={shotLabel} onOpen={setViewing} captions />}
              {shots.problems.map((p) => (
                <p key={p} className="muted small">
                  ⚠ {p}
                </p>
              ))}
            </section>
          )}

          {data.artifacts.length > 0 && (
            <section>
              <h3>Artefacts du run</h3>
              <ul className="tnr-artifacts small">
                {data.artifacts.map((a) => (
                  <li key={a.name}>
                    {a.webUrl ? (
                      <a href={safeHref(a.webUrl)} target="_blank" rel="noreferrer">
                        {a.name} ↗
                      </a>
                    ) : (
                      a.name
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
      {viewing && data && <ShotViewer buildId={data.build.id} shots={ordered} current={viewing} label={shotLabel} onChange={setViewing} onClose={() => setViewing(null)} />}
      </Modal>
      {prompting && data && (
        <PromptDialog
          title={`Prompt Claude Code · ${prompting.title}`}
          loadKey={`${data.build.id}|${prompting.job}|${prompting.name}`}
          load={() => tnrApi.testPrompt(data.build.id, prompting)}
          onClose={() => setPrompting(null)}
          intro={(p) => (
            <>
              <p className="small" style={{ margin: 0 }}>
                <strong>{p.title}</strong> · {p.pipeline} · run #{p.buildNumber} · job {p.job} ·{' '}
                {p.screenshots ? `${p.screenshots} capture${p.screenshots > 1 ? 's' : ''}` : 'sans capture'}
              </p>
              <p className="muted small" style={{ margin: 0 }}>
                À coller dans Claude Code, ouvert à la racine du repo des tests Playwright. Le prompt embarque l’erreur, la pile d’appels et les autres échecs du run ; les
                captures se téléchargent depuis Cockpit. Claude pose son diagnostic (test à corriger, régression du site, données ou environnement), puis attend ta validation
                avant de modifier quoi que ce soit.
              </p>
            </>
          )}
        />
      )}
    </>
  );
}

function Thumbs({
  buildId,
  shots,
  label,
  onOpen,
  captions = false,
}: {
  buildId: number;
  shots: Screenshot[];
  label: (s: Screenshot) => string;
  onOpen: (s: Screenshot) => void;
  captions?: boolean;
}) {
  return (
    <ul className="tnr-shots">
      {shots.map((s) => (
        <li key={`${s.artifact}/${s.file}`}>
          <button type="button" className="tnr-shot" onClick={() => onOpen(s)} title={`Agrandir la capture : ${label(s)}`}>
            <img src={tnrApi.screenshotUrl(buildId, s)} alt={`Capture d’écran : ${label(s)}`} loading="lazy" />
          </button>
          {captions && <span className="tnr-shot__caption small">{label(s)}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Capture en grand, par-dessus le dialogue. Echap ferme la capture (pas le dialogue), fleches pour passer a la suivante. */
function ShotViewer({
  buildId,
  shots,
  current,
  label,
  onChange,
  onClose,
}: {
  buildId: number;
  shots: Screenshot[];
  current: Screenshot;
  label: (s: Screenshot) => string;
  onChange: (s: Screenshot) => void;
  onClose: () => void;
}) {
  const index = Math.max(0, shots.indexOf(current));
  const go = useCallback((step: number) => onChange(shots[(index + step + shots.length) % shots.length] as Screenshot), [index, shots, onChange]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      else if (event.key === 'ArrowRight' && shots.length > 1) go(1);
      else if (event.key === 'ArrowLeft' && shots.length > 1) go(-1);
      else return;
      // Phase de capture : le dialogue en dessous ne voit pas la touche.
      event.stopImmediatePropagation();
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [go, onClose, shots.length]);

  const src = tnrApi.screenshotUrl(buildId, current);
  return createPortal(
    <div className="tnr-viewer" role="dialog" aria-modal="true" aria-label={`Capture d’écran : ${label(current)}`} onMouseDown={onClose}>
      <figure className="tnr-viewer__figure" onMouseDown={(e) => e.stopPropagation()}>
        <img src={src} alt={`Capture d’écran : ${label(current)}`} />
        <figcaption>
          <span className="strong">{label(current)}</span>
          {shots.length > 1 && (
            <span className="muted">
              {index + 1} / {shots.length}
            </span>
          )}
          <span className="tnr-viewer__actions">
            {shots.length > 1 && (
              <>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => go(-1)} aria-label="Capture précédente">
                  ←
                </button>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => go(1)} aria-label="Capture suivante">
                  →
                </button>
              </>
            )}
            <a className="btn btn--ghost btn--sm" href={src} target="_blank" rel="noreferrer">
              Taille réelle ↗
            </a>
            <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} aria-label="Fermer la capture">
              ✕
            </button>
          </span>
        </figcaption>
      </figure>
    </div>,
    document.body,
  );
}

function Step({ step, buildId }: { step: StepView; buildId: number }) {
  const [full, setFull] = useState<LogView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pre = useRef<HTMLPreElement>(null);

  // Les erreurs sont en fin de log : on y descend des l'affichage.
  useEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [full]);

  const loadFull = async () => {
    if (step.logId === null) return;
    setLoading(true);
    try {
      setFull(await tnrApi.log(buildId, step.logId));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const lines = full?.lines ?? step.tail;
  const truncatedTail = !full && step.lineCount !== null && step.tail.length > 0 && step.lineCount > step.tail.length;
  return (
    <article className="tnr-step">
      <header className="tnr-test__head">
        <span className="tag">{step.job.replace(/^TNR Playwright /, '')}</span>
        <span className="strong">{step.name}</span>
        <span className="muted small">{STEP_RESULT[step.result] ?? step.result}</span>
      </header>
      {step.issues.length > 0 && (
        <ul className="tnr-issues small">
          {step.issues.map((i, n) => (
            <li key={n} className={i.type === 'error' ? 'ko' : 'tnr-warn'}>
              {i.type === 'error' ? '✘' : '⚠'} {i.message}
            </li>
          ))}
        </ul>
      )}
      {lines.length > 0 && (
        <>
          {truncatedTail && <p className="muted small">{step.tail.length} dernières lignes sur {step.lineCount}</p>}
          {full && full.skipped > 0 && <p className="muted small">{full.skipped} premières lignes non affichées (log trop long) : voir Azure.</p>}
          <pre ref={pre} className={`tnr-pre tnr-log ${full ? 'tnr-log--full' : ''}`}>{lines.join('\n')}</pre>
        </>
      )}
      {error && <p className="banner banner--error small">{error}</p>}
      <div className="row-actions row-actions--tight">
        {step.logId !== null && !full && (
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => void loadFull()} disabled={loading}>
            {loading ? 'Lecture…' : 'Log complet'}
          </button>
        )}
        {step.webUrl && (
          <a className="btn btn--ghost btn--sm" href={safeHref(step.webUrl)} target="_blank" rel="noreferrer">
            Log dans Azure ↗
          </a>
        )}
      </div>
    </article>
  );
}
