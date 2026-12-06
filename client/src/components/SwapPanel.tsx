import type { BrandRow } from '../types';

interface Props {
  rows: BrandRow[];
  version: string | null;
  prodVersion: string | null;
  checking: boolean;
  onOpenNormal: (urls: string[]) => void;
  onOpenPrivate: (urls: string[]) => void;
  onCheckProd: () => void;
  notice: string | null;
}

/**
 * Etape 2 : la mise en production.
 *
 * Cockpit ne declenche JAMAIS le swap — c'est la regle posee des le
 * depart. Ce panneau se contente d'ouvrir les pages Azure ou le swap se fait
 * a la main, puis les sites de prod pour verifier le resultat. Le seul gain
 * vise ici est de supprimer les 7 recherches de pipeline dans le portail.
 */
export function SwapPanel({
  rows,
  version,
  prodVersion,
  checking,
  onOpenNormal,
  onOpenPrivate,
  onCheckProd,
  notice,
}: Props) {
  const ready = rows.filter((row) => row.derived === 'up-to-date');
  if (!ready.length || !version) return null;

  const swapped = rows.filter((row) => row.swapped);
  const toSwap = ready.filter((row) => !row.swapped);
  const releasePages = ready.map((row) => row.brand.definitionUrl).filter(Boolean) as string[];
  const prodUrls = rows.filter((row) => row.swapped && row.brand.prodUrl).map((r) => r.brand.prodUrl!);
  const allSwapped = toSwap.length === 0;

  return (
    <section className={`card card--swap ${allSwapped ? 'card--swap-done' : ''}`}>
      <header className="card__head">
        <h2>Mise en production</h2>
        <span className="muted small">
          {allSwapped ? (
            <>
              {swapped.length}/{rows.length} en prod sur <span className="mono">{version}</span>
            </>
          ) : (
            <>
              prod en <span className="mono">{prodVersion ?? '—'}</span> · {toSwap.length} swap
              {toSwap.length > 1 ? 's' : ''} à faire
            </>
          )}
        </span>
      </header>

      <p className="swap-note">
        {allSwapped ? (
          <>
            Le swap est fait sur toutes les brands à jour. Il reste à valider la production —
            les liens ci-dessous ouvrent les sites en navigation privée. Cockpit{' '}
            <strong>n'a rien déclenché</strong> : cette bascule a été faite dans Azure.
          </>
        ) : (
          <>
            Cockpit <strong>ne déclenche pas</strong> le swap et ne valide aucune
            approbation. Le bouton ouvre les pages Azure dans ta session normale — tu déclenches
            toi-même, comme avant, mais sans chercher les 7 pipelines un par un.
          </>
        )}
      </p>

      <div className="test-actions">
        <button
          type="button"
          className={`btn btn--lg ${allSwapped ? '' : 'btn--primary'}`}
          onClick={() => onOpenNormal(releasePages)}
          disabled={!releasePages.length}
        >
          Ouvrir {releasePages.length} page{releasePages.length > 1 ? 's' : ''} de release Azure
        </button>
        <button
          type="button"
          className={`btn btn--lg ${allSwapped ? 'btn--primary' : ''}`}
          onClick={() => onOpenPrivate(prodUrls)}
          disabled={!prodUrls.length}
          title={
            prodUrls.length
              ? 'Ouvre les sites de production en navigation privée'
              : 'Aucune brand swappée sur cette version, ou aucune URL de prod configurée'
          }
        >
          Ouvrir {prodUrls.length} site{prodUrls.length > 1 ? 's' : ''} de prod en navigation privée
        </button>
        <button type="button" className="btn" onClick={onCheckProd} disabled={checking}>
          {checking ? 'Vérification…' : 'Vérifier la prod'}
        </button>
      </div>

      {notice && <p className="notice-inline">{notice}</p>}

      <ul className="links">
        {rows.map(({ brand, swapped: isSwapped, derived, prodHealth }) => (
          <li key={brand.key}>
            <span
              className="brand__dot"
              style={{ background: brand.color ?? 'var(--accent)' }}
              aria-hidden
            />
            <span className="swap-name">{brand.name}</span>

            {derived !== 'up-to-date' ? (
              <span className="tag">pré-prod pas à jour</span>
            ) : isSwapped ? (
              <span className="tag tag--ok">swappé</span>
            ) : (
              <span className="tag tag--warn">à swapper</span>
            )}

            <span className="mono muted small">prod : {brand.prodVersion ?? '—'}</span>

            {brand.definitionUrl && (
              <button
                type="button"
                className="linkish"
                onClick={() => onOpenNormal([brand.definitionUrl!])}
              >
                Page release
              </button>
            )}
            {brand.prodUrl && isSwapped && (
              <button
                type="button"
                className="linkish"
                onClick={() => onOpenPrivate([brand.prodUrl!])}
              >
                Ouvrir la prod
              </button>
            )}
            {prodHealth && (
              <span className={`tag ${prodHealth.ok ? 'tag--ok' : 'tag--ko'}`}>
                {prodHealth.ok
                  ? `HTTP ${prodHealth.status}`
                  : (prodHealth.error ?? `HTTP ${prodHealth.status}`)}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
