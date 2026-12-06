import { useState } from 'react';
import type { Catalog } from '../types';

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
      <div className="versions" role="radiogroup" aria-label="Version à livrer">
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
                {entry.isPreprod && <span className="tag tag--preprod">déjà en pré-prod</span>}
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
            ? 'Réduire'
            : `Voir les ${catalog.versions.length - VISIBLE} versions plus anciennes`}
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
        Aucune CD n'a répondu. Vérifie le PAT et l'accès réseau à Azure DevOps — le détail de
        l'erreur est sur chaque ligne du tableau.
      </p>
    );
  }

  if (catalog.emptyReason === 'no-prod') {
    return (
      <p className="empty empty--ko">
        Aucune release déployée en production trouvée. Le stage de prod est cherché sous le nom{' '}
        <code>{prodStageName}</code> — s'il s'appelle autrement, corrige <code>stages.prod</code>{' '}
        dans <code>config/brands.json</code>.
      </p>
    );
  }

  return (
    <div className="uptodate">
      <span className="uptodate__badge">Rien à livrer</span>
      <p>
        Aucun build plus récent que la production. La pré-prod n'a rien de nouveau à recevoir.
        {catalog.prod.version && (
          <>
            {' '}
            Version en prod : <strong className="mono">{catalog.prod.version}</strong>.
          </>
        )}
      </p>
      <p className="muted small">
        Dès qu'une CD produira un build plus récent, il apparaîtra ici. « Actualiser » relit Azure
        DevOps.
      </p>
    </div>
  );
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
