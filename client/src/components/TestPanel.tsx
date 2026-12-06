import type { BrandRow } from '../types';
import { tr } from '../i18n';

interface Props {
  rows: BrandRow[];
  version: string | null;
  browserOk: boolean;
  checking: boolean;
  onOpenAll: (urls: string[]) => void;
  onOpenOne: (url: string) => void;
  onCheckAll: () => void;
  notice: string | null;
}

/**
 * Ce panneau ne depend PAS d'une livraison faite dans cette session : tant
 * qu'une brand est a jour en pre-prod, ses liens de test ont un sens. Sinon
 * on perdrait l'acces aux sites juste parce qu'on a rechargé la page.
 */
export function TestPanel({
  rows,
  version,
  browserOk,
  checking,
  onOpenAll,
  onOpenOne,
  onCheckAll,
  notice,
}: Props) {
  const withUrl = rows.filter((row) => row.brand.url);
  if (!withUrl.length) return null;

  const testable = withUrl.filter(
    (row) => row.run?.status === 'up' || (!row.run && row.derived === 'up-to-date'),
  );
  const urls = testable.map((row) => row.brand.url!);

  return (
    <section className="card card--test">
      <header className="card__head">
        <h2>{tr('Tester les sites', 'Test the sites')}</h2>
        <span className="muted small">
          {testable.length}/{withUrl.length} site{withUrl.length > 1 ? 's' : ''} {tr('en pré-prod', 'in pre-prod')}
          {version && (
            <>
              {' '}
              {tr('sur', 'on')} <span className="mono">{version}</span>
            </>
          )}
        </span>
      </header>

      <div className="test-actions">
        <button
          type="button"
          className="btn btn--primary btn--lg"
          onClick={() => onOpenAll(urls)}
          disabled={!urls.length}
        >
          {urls.length > 1
            ? tr(`Ouvrir ${urls.length} sites en navigation privée`, `Open ${urls.length} sites in a private window`)
            : tr(`Ouvrir ${urls.length} site en navigation privée`, `Open ${urls.length} site in a private window`)}
        </button>
        <button type="button" className="btn" onClick={onCheckAll} disabled={checking}>
          {checking ? tr('Vérification…', 'Checking…') : tr('Vérifier que tout répond', 'Check that everything responds')}
        </button>
      </div>

      {!browserOk && (
        <p className="warn-inline">
          {tr('Aucun navigateur Chromium détecté sur cette machine : renseigne', 'No Chromium browser detected on this machine: set')}
          <code> privateBrowser.executablePath </code> {tr('dans', 'in')} <code>config/brands.json</code>.
        </p>
      )}

      {notice && <p className="notice-inline">{notice}</p>}

      <ul className="links">
        {withUrl.map(({ brand, derived, run, health }) => {
          const ok = run?.status === 'up' || (!run && derived === 'up-to-date');
          return (
            <li key={brand.key}>
              <span
                className="brand__dot"
                style={{ background: brand.color ?? 'var(--accent)' }}
                aria-hidden
              />
              <button type="button" className="linkish" onClick={() => onOpenOne(brand.url!)}>
                {brand.name}
              </button>
              <span className="mono muted small">{brand.url}</span>
              {health && (
                <span className={`tag ${health.ok ? 'tag--ok' : 'tag--ko'}`}>
                  {health.ok ? `HTTP ${health.status}` : (health.error ?? `HTTP ${health.status}`)}
                </span>
              )}
              {!ok && !health && <span className="tag tag--warn">{tr('pas à jour', 'not up to date')}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
