import { useEffect, useState } from 'react';
import { safeHref } from '../safeUrl';
import { configApi } from '../api';
import { ErrorBox, Modal, Steps, toError } from './Modal';
import type { LibBrand, LibEnv, ReleaseOptions, ReleaseResults, SplitPlan } from './types';

type Err = { message: string; steps: string[] } | null;

/* --------------------------- Decoupage (split) --------------------------- */

export function SplitDialog({ env, onClose, onDone }: { env: string; onClose: () => void; onDone: () => void }) {
  const [plan, setPlan] = useState<SplitPlan | null>(null);
  const [createOnly, setCreateOnly] = useState(false);
  const [steps, setSteps] = useState<string[] | null>(null);
  const [error, setError] = useState<Err>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    configApi.splitPlan(env).then(setPlan, (err) => setError(toError(err)));
  }, [env]);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setSteps((await configApi.split(env, createOnly)).steps);
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
      onDone();
    }
  };

  const toLink = plan?.pipelines.filter((p) => !p.linked) ?? [];
  const canRun = !!plan && !plan.done && !plan.errors.length && !steps;

  return (
    <Modal
      title={`Découper les librairies — ${env}`}
      onClose={onClose}
      wide
      footer={
        steps ? (
          <button type="button" className="btn btn--primary" onClick={onClose}>
            Fermer
          </button>
        ) : (
          <>
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              Annuler
            </button>
            <button type="button" className="btn btn--primary" onClick={run} disabled={!canRun || busy}>
              {busy ? 'Découpage…' : createOnly ? 'Confirmer : créer les groupes' : 'Confirmer le découpage'}
            </button>
          </>
        )
      }
    >
      {!plan && !error && <p className="empty">Lecture du groupe source et des 7 pipelines…</p>}
      {plan && !steps && (
        <div className="plan">
          {plan.done ? (
            <p className="ok-inline">Rien à faire : les 7 pipelines lisent déjà les groupes découpés sur {plan.stage}.</p>
          ) : (
            <>
              <p>
                Source : <strong className="mono">{plan.sourceName}</strong>
                {plan.source && ` (${plan.source.count} variables)`}. Elle n'est jamais modifiée : c'est le chemin de
                retour.
              </p>
              <h3>Groupes</h3>
              <ul className="plain">
                {plan.groups.map((g) => (
                  <li key={g.name}>
                    <span className={`tag ${g.exists ? 'tag--ok' : 'tag--warn'}`}>{g.exists ? 'existe' : 'à créer'}</span>{' '}
                    <span className="mono">{g.name}</span> <span className="muted">({g.count} variables)</span>
                  </li>
                ))}
              </ul>
              <h3>Pipelines (stage {plan.stage})</h3>
              <ul className="plain">
                {plan.pipelines.map((p) => (
                  <li key={p.name}>
                    <span className={`tag ${p.linked ? 'tag--ok' : 'tag--warn'}`}>{p.linked ? 'déjà lié' : 'à lier'}</span>{' '}
                    <span className="mono">{p.name}</span>
                    {!p.linked && <span className="muted"> → -Global + -{p.label}</span>}
                  </li>
                ))}
              </ul>
              {plan.errors.map((e) => (
                <p key={e} className="warn-inline prewrap">
                  {e}
                </p>
              ))}
              {!plan.errors.length && (
                <>
                  <label className="check">
                    <input type="checkbox" checked={createOnly} onChange={() => setCreateOnly((c) => !c)} />
                    Créer et vérifier les groupes seulement, sans lier les {toLink.length} pipelines
                  </label>
                  <p className="notice-inline">
                    Chaque pipeline est sauvegardée dans <code>backups/</code>, modifiée, puis relue : arrêt au premier
                    écart. Pour revenir en arrière : relier {plan.sourceName} sur le stage (Edit &gt; Variables &gt;
                    Variable groups).
                  </p>
                </>
              )}
            </>
          )}
        </div>
      )}
      {steps && (
        <>
          <p className="ok-inline">Terminé et vérifié.</p>
          <Steps steps={steps} />
          <p className="notice-inline">Prochaine étape : créer de nouvelles releases (une release existante garde ses anciens liens).</p>
        </>
      )}
      <ErrorBox error={error} />
    </Modal>
  );
}

/* --------------------------- Nouvelles releases --------------------------- */

export function ReleaseDialog({
  envs,
  brands,
  initialEnv,
  initialBrands,
  onClose,
  onDone,
}: {
  envs: LibEnv[];
  brands: LibBrand[];
  initialEnv: string;
  initialBrands: string[];
  onClose: () => void;
  onDone: (env: string, okBrandKeys: string[]) => void;
}) {
  const [env, setEnv] = useState(initialEnv);
  const [options, setOptions] = useState<ReleaseOptions | null>(null);
  const [version, setVersion] = useState<string>('');
  const [selected, setSelected] = useState<string[]>(initialBrands.length ? initialBrands : brands.map((b) => b.key));
  const [deploy, setDeploy] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [results, setResults] = useState<ReleaseResults | null>(null);
  const [error, setError] = useState<Err>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setOptions(null);
    setError(null);
    configApi.releaseOptions(env).then(
      (o) => {
        setOptions(o);
        setVersion(o.defaultVersion ?? o.versions[0]?.version ?? '');
      },
      (err) => setError(toError(err)),
    );
  }, [env]);

  const entry = options?.versions.find((v) => v.version === version);
  const available = (key: string) => !!entry?.availableIn.includes(key);
  const targets = selected.filter(available);
  const stage = envs.find((e) => e.key === env)?.stage ?? env;
  const name = (key: string) => brands.find((b) => b.key === key)?.name ?? key;

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await configApi.createReleases({ env, version, brandKeys: targets, deploy });
      setResults(r);
      onDone(env, r.results.filter((x) => x.ok).map((x) => x.brandKey));
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  };

  const footer = results ? (
    <button type="button" className="btn btn--primary" onClick={onClose}>
      Fermer
    </button>
  ) : confirming ? (
    <>
      <button type="button" className="btn btn--ghost" onClick={() => setConfirming(false)} disabled={busy}>
        Retour
      </button>
      <button type="button" className="btn btn--primary" onClick={run} disabled={busy}>
        {busy ? 'Création…' : 'Confirmer'}
      </button>
    </>
  ) : (
    <>
      <button type="button" className="btn btn--ghost" onClick={onClose}>
        Annuler
      </button>
      <button type="button" className="btn btn--primary" onClick={() => setConfirming(true)} disabled={!targets.length || !version}>
        Voir le récapitulatif
      </button>
    </>
  );

  return (
    <Modal title="Créer de nouvelles releases" onClose={onClose} footer={footer} wide={!!results}>
      {!confirming && !results && (
        <>
          <div className="field">
            <span className="field__label">Environnement</span>
            <div className="segmented">
              {envs.map((e) => (
                <button key={e.key} type="button" className={`segmented__item ${env === e.key ? 'is-on' : ''}`} onClick={() => setEnv(e.key)}>
                  {e.key}
                </button>
              ))}
            </div>
          </div>
          {!options && !error && <p className="empty">Lecture des releases…</p>}
          {options && (
            <>
              <label className="field">
                <span className="field__label">Version (par défaut : celle de la dernière release créée)</span>
                <select className="input mono" value={version} onChange={(e) => setVersion(e.target.value)}>
                  {options.versions.map((v) => (
                    <option key={v.version} value={v.version}>
                      {v.version} — {new Date(v.createdOn).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                      {v.availableIn.length < brands.length ? ` (${v.availableIn.length}/${brands.length} brands)` : ''}
                    </option>
                  ))}
                </select>
              </label>
              <div className="field">
                <span className="field__label">Brands</span>
                <div className="checks checks--column">
                  {options.brands.map((b) => (
                    <label key={b.brandKey} className={`check ${available(b.brandKey) ? '' : 'is-disabled'}`}>
                      <input
                        type="checkbox"
                        disabled={!available(b.brandKey)}
                        checked={selected.includes(b.brandKey) && available(b.brandKey)}
                        onChange={() =>
                          setSelected((s) => (s.includes(b.brandKey) ? s.filter((k) => k !== b.brandKey) : [...s, b.brandKey]))
                        }
                      />
                      {name(b.brandKey)}
                      <span className="muted small mono">{b.error ? 'erreur' : available(b.brandKey) ? `dernière : ${b.latest ?? '—'}` : 'version absente'}</span>
                    </label>
                  ))}
                </div>
              </div>
              <label className="check">
                <input type="checkbox" checked={deploy} onChange={() => setDeploy((d) => !d)} />
                Déployer ensuite le stage <strong>{stage}</strong>
              </label>
              {env === 'Production' && (
                <p className="notice-inline">
                  Production se lit sur le stage de pré-production. Sans déploiement ici, la nouvelle release devient
                  la cible de l'onglet Release (suivi live et health check). Le swap n'est jamais déclenché.
                </p>
              )}
            </>
          )}
        </>
      )}

      {confirming && !results && (
        <div className="plan">
          <p>
            Créer <strong>{targets.length}</strong> release(s) en <strong className="mono">{version}</strong>, tous les
            stages en manuel (rien ne part tout seul)
            {deploy ? (
              <>
                , puis déployer le stage <strong>{stage}</strong>.
              </>
            ) : (
              '. Aucun déploiement.'
            )}
          </p>
          <ul className="plain">
            {targets.map((k) => (
              <li key={k}>{name(k)}</li>
            ))}
          </ul>
        </div>
      )}

      {results && (
        <div className="table-wrap">
          <table className="table table--dense">
            <thead>
              <tr>
                <th>Brand</th>
                <th>Release</th>
                <th>Résultat</th>
              </tr>
            </thead>
            <tbody>
              {results.results.map((r) => (
                <tr key={r.brandKey}>
                  <td>{name(r.brandKey)}</td>
                  <td>
                    {r.webUrl ? (
                      <a href={safeHref(r.webUrl)} target="_blank" rel="noreferrer" className="mono">
                        {r.releaseName ?? `#${r.releaseId}`}
                      </a>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    {r.ok ? (
                      <span className="tag tag--ok">{r.deployed ? `créée, ${stage} lancé` : 'créée'}</span>
                    ) : (
                      <span className="ko small">{r.error}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="notice-inline">Le suivi des déploiements se fait sur Azure (liens ci-dessus).</p>
        </div>
      )}
      <ErrorBox error={error} />
    </Modal>
  );
}
