import { useState } from 'react';
import type { Catalog } from '../types';
import { locale, tr } from '../i18n';

interface Props {
  catalog: Catalog;
  value: string | null;
  onChange: (version: string) => void;
  disabled?: boolean;
  prodStageName?: string;
}

const VISIBLE = 5;

export function VersionPicker({ catalog, value, onChange, disabled, prodStageName }: Props) {
  const [expanded, setExpanded] = useState(false);
  const versions = expanded ? catalog.versions : catalog.versions.slice(0, VISIBLE);

  if (!catalog.versions.length) {
    return <EmptyState catalog={catalog} prodStageName={prodStageName} />;
  }

  return (
    <div>
      <div className="versions" role="radiogroup" aria-label={tr('Version à livrer', 'Version to deploy')}>
        {versions.map((entry) => {
          const selected = entry.version === value;
          return (
            <button
              key={entry.version}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              className={`version ${selected ? 'is-selected' : ''}`}
              onClick={() => onChange(entry.version)}
            >
              <span className="version__number">{entry.version}</span>
              <span className="version__date">{formatDate(entry.createdOn)}</span>
              <span className="version__tags">
                {entry.isPreprod && <span className="tag tag--preprod">{tr('déjà en pré-prod', 'already in pre-prod')}</span>}
                {entry.complete ? (
                  <span className="tag tag--ok">{entry.availableIn.length} brands</span>
                ) : (
                  <span className="tag tag--warn">
                    {entry.availableIn.length}/{entry.availableIn.length + entry.missingIn.length}{' '}
                    brands
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {catalog.versions.length > VISIBLE && (
        <button type="button" className="linkish" onClick={() => setExpanded((v) => !v)}>
          {expanded
            ? tr('Réduire', 'Show less')
            : tr(`Voir les ${catalog.versions.length - VISIBLE} versions plus anciennes`, `Show ${catalog.versions.length - VISIBLE} older versions`)}
        </button>
      )}
    </div>
  );
}

/** Rien à livrer : trois causes bien distinctes, trois messages. */
function EmptyState({ catalog, prodStageName }: { catalog: Catalog; prodStageName?: string }) {
  if (catalog.emptyReason === 'connection') {
    return (
      <p className="empty empty--ko">
        {tr(
          "Aucune CD n'a répondu. Vérifie le PAT et l'accès réseau à Azure DevOps — le détail de l'erreur est sur chaque ligne du tableau.",
          'No CD responded. Check the PAT and network access to Azure DevOps — the error details are on each row of the table.',
        )}
      </p>
    );
  }

  if (catalog.emptyReason === 'no-prod') {
    return (
      <p className="empty empty--ko">
        {tr('Aucune release déployée en production trouvée. Le stage de prod est cherché sous le nom', 'No release deployed to production found. The prod stage is looked up under the name')}{' '}
        <code>{prodStageName}</code> — {tr("s'il s'appelle autrement, corrige", 'if it has another name, fix')} <code>stages.prod</code>{' '}
        {tr('dans', 'in')} <code>config/brands.json</code>.
      </p>
    );
  }

  return (
    <div className="uptodate">
      <span className="uptodate__badge">{tr('Rien à livrer', 'Nothing to deploy')}</span>
      <p>
        {tr("Aucun build plus récent que la production. La pré-prod n'a rien de nouveau à recevoir.", 'No build newer than production. Pre-prod has nothing new to receive.')}
        {catalog.prod.version && (
          <>
            {' '}
            {tr('Version en prod :', 'Version in prod:')} <strong className="mono">{catalog.prod.version}</strong>.
          </>
        )}
      </p>
      <p className="muted small">
        {tr(
          "Dès qu'une CD produira un build plus récent, il apparaîtra ici. « Actualiser » relit Azure DevOps.",
          'As soon as a CD produces a newer build, it will show up here. “Refresh” reloads Azure DevOps.',
        )}
      </p>
    </div>
  );
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleString(locale(), {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
