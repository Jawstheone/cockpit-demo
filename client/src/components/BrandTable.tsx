import type { BrandRow, DerivedState } from '../types';
import { safeHref } from '../safeUrl';
import { StatusPill, Stepper } from './StatusPill';
import { tr } from '../i18n';

interface Props {
  rows: BrandRow[];
  onOpenOne: (url: string) => void;
}

const derivedLabel = (): Record<DerivedState, string> => ({
  'up-to-date': tr('À jour', 'Up to date'),
  'to-deploy': tr('À livrer', 'To deploy'),
  absent: tr('Version absente', 'Version missing'),
  error: tr('Erreur', 'Error'),
});

const DERIVED_TONE: Record<DerivedState, string> = {
  'up-to-date': 'ok',
  'to-deploy': 'todo',
  absent: 'muted',
  error: 'ko',
};

/** "SitesFront-FB-WebApp-CD.2573" -> "#2573" */
function shortRelease(name: string) {
  const last = name.split('.').pop();
  return last && /^\d+$/.test(last) ? `#${last}` : name;
}

export function BrandTable({ rows, onOpenOne }: Props) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Brand</th>
            <th>Prod</th>
            <th>{tr('Pré-prod actuelle', 'Current pre-prod')}</th>
            <th>{tr('Cible', 'Target')}</th>
            <th>{tr('État', 'Status')}</th>
            <th>{tr('Détail', 'Details')}</th>
            <th aria-label={tr('Actions', 'Actions')} />
          </tr>
        </thead>
        <tbody>
          {rows.map(({ brand, candidate, target, derived, run, health }) => {
            const rowClass = run
              ? `row--${run.status}`
              : derived === 'up-to-date'
                ? 'row--up'
                : derived === 'error'
                  ? 'row--failed'
                  : undefined;

            return (
              <tr key={brand.key} className={rowClass}>
                <th scope="row">
                  <span className="brand">
                    <span
                      className="brand__dot"
                      style={{ background: brand.color ?? 'var(--accent)' }}
                      aria-hidden
                    />
                    <span>
                      <span className="brand__name">{brand.name}</span>
                      {brand.definitionUrl && (
                        <a
                          className="brand__def"
                          href={safeHref(brand.definitionUrl)}
                          target="_blank"
                          rel="noreferrer"
                          title={brand.pipeline ?? `Release definition ${brand.definitionId}`}
                        >
                          {brand.pipeline ?? `CD #${brand.definitionId}`}
                        </a>
                      )}
                    </span>
                  </span>
                </th>

                <td className="mono muted">{brand.prodVersion ?? '—'}</td>
                <td className="mono">
                  {brand.preprodVersion ? (
                    <span className={derived === 'up-to-date' ? 'ok-text' : undefined}>
                      {brand.preprodVersion}
                    </span>
                  ) : (
                    '—'
                  )}
                </td>

                <td className="mono">
                  {brand.error ? (
                    <span className="tag tag--ko">{tr('erreur', 'error')}</span>
                  ) : !target ? (
                    <span className="tag tag--warn">{tr('absente', 'missing')}</span>
                  ) : (
                    <span className="target">
                      <span className={derived === 'up-to-date' ? 'muted' : 'strong'}>{target}</span>
                      {/* Le lien vers la release n'existe que s'il y a quelque chose
                          a livrer. Apres un swap, la reference est la version en
                          prod : plus de release cible, mais la version reste utile. */}
                      {candidate && (
                        <a
                          className="target__release"
                          href={safeHref(candidate.webUrl)}
                          target="_blank"
                          rel="noreferrer"
                          title={candidate.releaseName}
                        >
                          {shortRelease(candidate.releaseName)}
                          {candidate.releaseCount > 1 && (
                            <span
                              className="target__dupe"
                              title={tr(
                                `${candidate.releaseCount} releases portent ce numéro de build — la plus récente est ciblée`,
                                `${candidate.releaseCount} releases share this build number — the most recent one is targeted`,
                              )}
                            >
                              +{candidate.releaseCount - 1}
                            </span>
                          )}
                        </a>
                      )}
                    </span>
                  )}
                </td>

                <td>
                  {run ? (
                    <span className="cell-status">
                      <StatusPill status={run.status} />
                      <Stepper status={run.status} />
                    </span>
                  ) : (
                    <span className={`pill pill--${DERIVED_TONE[derived]}`}>
                      {derived === 'up-to-date' && <span className="pill__dot" aria-hidden />}
                      {derivedLabel()[derived]}
                    </span>
                  )}
                </td>

                <td className="detail">
                  {brand.error ? (
                    <span className="ko">{brand.error}</span>
                  ) : run?.message ? (
                    <span className="muted">{run.message}</span>
                  ) : health ? (
                    <span className={health.ok ? 'ok-text' : 'ko'}>
                      {health.ok ? tr(`Site UP (HTTP ${health.status})`, `Site up (HTTP ${health.status})`) : tr(`Injoignable : ${health.error ?? health.status}`, `Unreachable: ${health.error ?? health.status}`)}
                    </span>
                  ) : derived === 'up-to-date' ? (
                    <span className="muted">{tr(`Pré-prod déjà en ${brand.preprodVersion}`, `Pre-prod already on ${brand.preprodVersion}`)}</span>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>

                <td className="actions">
                  {safeHref(run?.webUrl ?? candidate?.webUrl) && (
                    <a
                      className="btn btn--ghost btn--sm"
                      href={safeHref(run?.webUrl ?? candidate!.webUrl)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Logs
                    </a>
                  )}
                  {brand.url && (
                    <button
                      type="button"
                      className={`btn btn--sm ${
                        run?.status === 'up' || derived === 'up-to-date' ? 'btn--primary' : 'btn--ghost'
                      }`}
                      onClick={() => onOpenOne(brand.url!)}
                      title={tr(`Ouvrir ${brand.url} en navigation privée`, `Open ${brand.url} in a private window`)}
                    >
                      {tr('Tester', 'Test')}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
