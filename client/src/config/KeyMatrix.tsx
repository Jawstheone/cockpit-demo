import { tr } from '../i18n';
import type { Cell, LibBrand, LibEnv, Matrix, PresentCell } from './types';

/** Valeur la plus frequente d'une colonne : sert a reperer la brand qui diverge. */
function majority(cells: Cell[]) {
  const counts = new Map<string, number>();
  for (const c of cells) if (c.state === 'present' && c.value !== null) counts.set(c.value, (counts.get(c.value) ?? 0) + 1);
  if (counts.size < 2) return null;
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

function short(value: string) {
  return value.length > 48 ? `${value.slice(0, 46)}…` : value;
}

export function KeyMatrix({
  matrix,
  envs,
  brands,
  onEdit,
}: {
  matrix: Matrix;
  envs: LibEnv[];
  brands: LibBrand[];
  onEdit: (cell: PresentCell, brandKey: string, env: string) => void;
}) {
  const ref = Object.fromEntries(
    envs.map((e) => [e.key, majority(matrix.rows.map((r) => r.cells[e.key]))]),
  );

  return (
    <div className="table-wrap">
      <table className="table matrix">
        <thead>
          <tr>
            <th>Brand</th>
            {envs.map((e) => (
              <th key={e.key}>
                {e.key} <span className="muted matrix__stage">{e.stage}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.rows.map((row) => {
            const brand = brands.find((b) => b.key === row.brandKey);
            return (
              <tr key={row.brandKey}>
                <th>
                  <span className="brand">
                    <span className="brand__dot" style={{ background: brand?.color ?? 'var(--text-muted)' }} />
                    <span className="brand__name">{brand?.name ?? row.brandKey}</span>
                  </span>
                </th>
                {envs.map((e) => {
                  const cell = row.cells[e.key];
                  if (!cell || cell.state === 'error') {
                    return (
                      <td key={e.key}>
                        <span className="ko small" title={cell?.state === 'error' ? cell.error : undefined}>
                          {tr('erreur', 'error')}
                        </span>
                      </td>
                    );
                  }
                  if (cell.state === 'absent') {
                    return (
                      <td key={e.key}>
                        <span className="muted" title={tr('Clé absente des groupes lus par ce stage', 'Key missing from the groups read by this stage')}>
                          —
                        </span>
                      </td>
                    );
                  }
                  const diverges = ref[e.key] !== null && cell.value !== ref[e.key];
                  return (
                    <td key={e.key}>
                      <button
                        type="button"
                        className={`cell ${diverges ? 'cell--diff' : ''}`}
                        onClick={() => onEdit(cell, row.brandKey, e.key)}
                        title={`${cell.groupName}\n${cell.variableName}${cell.value ? `\n\n${cell.value}` : ''}`}
                      >
                        <span className="cell__value mono">
                          {cell.isSecret ? '••••••' : cell.value === '' ? <em className="muted">{tr('(vide)', '(empty)')}</em> : short(cell.value ?? '')}
                        </span>
                        <span className="cell__meta">
                          <span className={`origin origin--${cell.origin}`}>{cell.origin === 'global' ? tr('commun', 'shared') : tr('spécifique', 'specific')}</span>
                          {cell.shadowed.length > 0 && (
                            <span className="tag tag--warn" title={cell.shadowed.map((s) => `${s.groupName} : ${s.value}`).join('\n')}>
                              {tr('doublon', 'duplicate')}
                            </span>
                          )}
                          {cell.precedence === 'unknown' && cell.shadowed.length > 0 && (
                            <span className="tag tag--ko" title={tr('Ordre des étapes de substitution non reconnu : priorité supposée à la valeur spécifique', 'Unrecognized substitution step order: the specific value is assumed to take precedence')}>
                              ?
                            </span>
                          )}
                        </span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
