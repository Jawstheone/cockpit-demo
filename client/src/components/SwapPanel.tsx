import type { BrandRow } from '../types';
import { lang, tr } from '../i18n';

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
        <h2>{tr('Mise en production', 'Production swap')}</h2>
        <span className="muted small">
          {allSwapped ? (
            <>
              {swapped.length}/{rows.length} {tr('en prod sur', 'in prod on')} <span className="mono">{version}</span>
            </>
          ) : (
            <>
              {tr('prod en', 'prod on')} <span className="mono">{prodVersion ?? '—'}</span> · {toSwap.length} swap
              {toSwap.length > 1 ? 's' : ''} {tr('à faire', 'to do')}
            </>
          )}
        </span>
      </header>

      <p className="swap-note">
        {allSwapped ? (
          lang() === 'en' ? (
            <>
              The swap is done on every up-to-date brand. Production still needs to be validated —
              the links below open the sites in a private window. Cockpit{' '}
              <strong>triggered nothing</strong>: this switch was made in Azure.
            </>
          ) : (
            <>
              Le swap est fait sur toutes les brands à jour. Il reste à valider la production —
              les liens ci-dessous ouvrent les sites en navigation privée. Cockpit{' '}
              <strong>n'a rien déclenché</strong> : cette bascule a été faite dans Azure.
            </>
          )
        ) : lang() === 'en' ? (
          <>
            Cockpit <strong>does not trigger</strong> the swap and approves nothing. The button opens
            the Azure pages in your normal session — you trigger it yourself, as before, but without
            searching for the 7 pipelines one by one.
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
          {releasePages.length > 1
            ? tr(`Ouvrir ${releasePages.length} pages de release Azure`, `Open ${releasePages.length} Azure release pages`)
            : tr(`Ouvrir ${releasePages.length} page de release Azure`, `Open ${releasePages.length} Azure release page`)}
        </button>
        <button
          type="button"
          className={`btn btn--lg ${allSwapped ? 'btn--primary' : ''}`}
          onClick={() => onOpenPrivate(prodUrls)}
          disabled={!prodUrls.length}
          title={
            prodUrls.length
              ? tr('Ouvre les sites de production en navigation privée', 'Opens the production sites in a private window')
              : tr('Aucune brand swappée sur cette version, ou aucune URL de prod configurée', 'No brand swapped on this version, or no prod URL configured')
          }
        >
          {prodUrls.length > 1
            ? tr(`Ouvrir ${prodUrls.length} sites de prod en navigation privée`, `Open ${prodUrls.length} prod sites in a private window`)
            : tr(`Ouvrir ${prodUrls.length} site de prod en navigation privée`, `Open ${prodUrls.length} prod site in a private window`)}
        </button>
        <button type="button" className="btn" onClick={onCheckProd} disabled={checking}>
          {checking ? tr('Vérification…', 'Checking…') : tr('Vérifier la prod', 'Check prod')}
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
              <span className="tag">{tr('pré-prod pas à jour', 'pre-prod not up to date')}</span>
            ) : isSwapped ? (
              <span className="tag tag--ok">{tr('swappé', 'swapped')}</span>
            ) : (
              <span className="tag tag--warn">{tr('à swapper', 'to swap')}</span>
            )}

            <span className="mono muted small">{tr('prod :', 'prod:')} {brand.prodVersion ?? '—'}</span>

            {brand.definitionUrl && (
              <button
                type="button"
                className="linkish"
                onClick={() => onOpenNormal([brand.definitionUrl!])}
              >
                {tr('Page release', 'Release page')}
              </button>
            )}
            {brand.prodUrl && isSwapped && (
              <button
                type="button"
                className="linkish"
                onClick={() => onOpenPrivate([brand.prodUrl!])}
              >
                {tr('Ouvrir la prod', 'Open prod')}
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
