import { useEffect, useState } from 'react';
import { configApi } from '../api';
import { tr } from '../i18n';
import { ChangeDialog } from './ChangeDialog';
import { InlineValue, jsonError } from './GroupEditor';
import { ErrorBox, Modal, toError } from './Modal';
import type { ApplyResult, CopyItem, DuplicateSource, Intent, KeyGrid, LibBrand, LibEnv } from './types';

/** Ligne « commune » : pas de brand. */
const COMMON = '';
const rowId = (brandKey: string | null) => brandKey ?? COMMON;
const cellId = (row: string, env: string) => `${row}|${env}`;

/** Valeurs voulues, par case. Une case sans valeur voulue n'est pas touchee. */
type Draft = Record<string, string>;

interface Sheet {
  grid: KeyGrid;
  /** Case dont la valeur est dupliquee. */
  source: string;
  draft: Draft;
}

function cellAt(grid: KeyGrid, id: string) {
  const [row, env] = id.split('|');
  return grid.rows.find((r) => rowId(r.brandKey) === row)?.cells[env];
}

/** Proposition de depart : les environnements ou la ligne d'origine n'a pas encore la cle. */
function openSheet(grid: KeyGrid, envs: LibEnv[], wanted?: DuplicateSource): Sheet {
  const existing = grid.rows.flatMap((r) =>
    envs.filter((e) => r.cells[e.key]?.value != null).map((e) => cellId(rowId(r.brandKey), e.key)),
  );
  const asked = wanted?.env ? cellId(rowId(wanted.brandKey ?? null), wanted.env) : '';
  const source = existing.includes(asked) ? asked : (existing[0] ?? '');
  const draft: Draft = {};
  const value = source ? cellAt(grid, source)?.value : null;
  if (value != null) {
    const row = source.split('|')[0];
    for (const e of envs) {
      const cell = cellAt(grid, cellId(row, e.key));
      if (cell && cell.value === null && !cell.error) draft[cellId(row, e.key)] = value;
    }
  }
  return { grid, source, draft };
}

function changesOf(sheet: Sheet): CopyItem[] {
  return Object.entries(sheet.draft).flatMap(([id, value]) => {
    if (cellAt(sheet.grid, id)?.value === value) return [];
    const [row, env] = id.split('|');
    return [{ key: sheet.grid.key, brandKey: row === COMMON ? null : row, env, value }];
  });
}

/**
 * Recopie une ou plusieurs cles vers d'autres environnements et brands, avec une
 * valeur ajustable dans chaque case. Une valeur existante n'est jamais ecrasee
 * sans une action explicite.
 */
export function DuplicateDialog({
  sources,
  envs,
  brands,
  onClose,
  onApplied,
}: {
  sources: DuplicateSource[];
  envs: LibEnv[];
  brands: LibBrand[];
  onClose: () => void;
  onApplied: (r: ApplyResult) => void;
}) {
  const keys = [...new Set(sources.map((s) => s.key))];
  const [sheets, setSheets] = useState<Record<string, Sheet> | null>(null);
  const [active, setActive] = useState(keys[0]);
  const [error, setError] = useState<{ message: string; steps: string[] } | null>(null);
  const [bulkEnvs, setBulkEnvs] = useState<string[]>(envs.map((e) => e.key));
  const [bulkRows, setBulkRows] = useState<string[]>([]);
  const [overwrite, setOverwrite] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const next: Record<string, Sheet> = {};
        // La premiere lecture rafraichit le cache du serveur, les suivantes en profitent.
        for (const [i, key] of keys.entries()) {
          next[key] = openSheet(await configApi.grid(key, i === 0), envs, sources.find((s) => s.key === key));
        }
        if (!cancelled) setSheets(next);
      } catch (err) {
        if (!cancelled) setError(toError(err));
      }
    })();
    return () => {
      cancelled = true;
    };
    // Les sources sont fixees a l'ouverture de la popin.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!sheets) {
    return (
      <Modal title={tr('Dupliquer', 'Duplicate')} onClose={onClose}>
        {error ? <ErrorBox error={error} /> : <p className="empty">{tr('Lecture…', 'Loading…')}</p>}
      </Modal>
    );
  }

  const sheet = sheets[active];
  const { grid, source, draft } = sheet;
  const sourceValue = source ? (cellAt(grid, source)?.value ?? null) : null;
  const rowName = (row: string) => (row === COMMON ? tr('Commune', 'Shared') : (brands.find((b) => b.key === row)?.name ?? row));
  const update = (patch: Partial<Sheet>) => setSheets((all) => ({ ...all, [active]: { ...all![active], ...patch } }));
  const setCell = (id: string, value: string) => update({ draft: { ...draft, [id]: value } });
  const clearCell = (id: string) => update({ draft: Object.fromEntries(Object.entries(draft).filter(([k]) => k !== id)) });

  const fill = () => {
    if (sourceValue === null) return;
    const next = { ...draft };
    for (const row of bulkRows) {
      for (const env of bulkEnvs) {
        const id = cellId(row, env);
        const cell = cellAt(grid, id);
        if (!cell || cell.error || id === source) continue;
        const current = next[id] ?? cell.value;
        if (current === null || overwrite) next[id] = sourceValue;
      }
    }
    update({ draft: next });
  };

  const toggle = (list: string[], item: string) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

  const items = keys.flatMap((k) => changesOf(sheets[k]));
  const bad = items.find((i) => jsonError(i.value));
  const invalid = bad ? `${bad.key} — ${rowName(rowId(bad.brandKey))} · ${bad.env}${tr(' : JSON invalide', ': invalid JSON')}` : null;
  const intent: Intent | null = invalid || !items.length ? null : { op: 'copy', items };

  return (
    <ChangeDialog
      title={keys.length > 1 ? tr(`Dupliquer ${keys.length} clés`, `Duplicate ${keys.length} keys`) : tr(`Dupliquer ${keys[0]}`, `Duplicate ${keys[0]}`)}
      intent={intent}
      invalid={invalid}
      brands={brands}
      onClose={onClose}
      onApplied={onApplied}
      wide
    >
      {keys.length > 1 && (
        <div className="segmented segmented--sm">
          {keys.map((k) => (
            <button key={k} type="button" className={`segmented__item mono ${k === active ? 'is-on' : ''}`} onClick={() => setActive(k)}>
              {k} ({changesOf(sheets[k]).length})
            </button>
          ))}
        </div>
      )}

      <label className="field">
        <span className="field__label">{tr('Valeur à dupliquer', 'Value to duplicate')}</span>
        <select className="input mono" value={source} onChange={(e) => update({ source: e.target.value })}>
          {!source && <option value="">{tr("Cette clé n'existe nulle part", 'This key does not exist anywhere')}</option>}
          {grid.rows.flatMap((r) =>
            envs
              .filter((e) => r.cells[e.key]?.value != null)
              .map((e) => {
                const value = r.cells[e.key].value!;
                return (
                  <option key={cellId(rowId(r.brandKey), e.key)} value={cellId(rowId(r.brandKey), e.key)}>
                    {rowName(rowId(r.brandKey))} · {e.key}{tr(' : ', ': ')}{value.length > 50 ? `${value.slice(0, 48)}…` : value || tr('(vide)', '(empty)')}
                  </option>
                );
              }),
          )}
        </select>
      </label>

      <div className="dup-bulk">
        <div className="checks">
          <strong className="small">{tr('Vers', 'To')}</strong>
          {envs.map((e) => (
            <label key={e.key} className="check">
              <input type="checkbox" checked={bulkEnvs.includes(e.key)} onChange={() => setBulkEnvs((l) => toggle(l, e.key))} />
              {e.key}
            </label>
          ))}
        </div>
        <div className="checks">
          <strong className="small">{tr('Pour', 'For')}</strong>
          <label className="check">
            <input type="checkbox" checked={bulkRows.includes(COMMON)} onChange={() => setBulkRows((l) => toggle(l, COMMON))} />
            {tr('Commune', 'Shared')}
          </label>
          <label className="check check--all">
            <input
              type="checkbox"
              checked={brands.every((b) => bulkRows.includes(b.key))}
              onChange={() =>
                setBulkRows((l) => [
                  ...l.filter((r) => r === COMMON),
                  ...(brands.every((b) => l.includes(b.key)) ? [] : brands.map((b) => b.key)),
                ])
              }
            />
            {tr('Toutes les brands', 'All brands')}
          </label>
          {brands.map((b) => (
            <label key={b.key} className="check">
              <input type="checkbox" checked={bulkRows.includes(b.key)} onChange={() => setBulkRows((l) => toggle(l, b.key))} />
              {b.name}
            </label>
          ))}
        </div>
        <div className="row-actions row-actions--tight">
          <button type="button" className="btn btn--sm" onClick={fill} disabled={sourceValue === null || !bulkRows.length || !bulkEnvs.length}>
            {tr('Remplir les cases', 'Fill cells')}
          </button>
          <label className="check">
            <input type="checkbox" checked={overwrite} onChange={() => setOverwrite((o) => !o)} />
            {tr('Remplacer aussi les valeurs existantes', 'Also replace existing values')}
          </label>
        </div>
      </div>

      <div className="group-toolbar">
        <span className={`tag ${items.length ? 'tag--warn' : ''}`}>{items.length > 1 ? tr(`${items.length} écritures prévues`, `${items.length} planned writes`) : tr(`${items.length} écriture prévue`, `${items.length} planned write`)}</span>
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => update({ draft: {} })} disabled={!Object.keys(draft).length}>
          {tr('Tout vider', 'Clear all')}
        </button>
      </div>

      <div className="table-wrap">
        <table className="table matrix dup-grid">
          <thead>
            <tr>
              <th>{tr('Portée', 'Scope')}</th>
              {envs.map((e) => (
                <th key={e.key}>{e.key}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {grid.rows.map((r) => {
              const row = rowId(r.brandKey);
              return (
                <tr key={row}>
                  <th>{rowName(row)}</th>
                  {envs.map((e) => {
                    const id = cellId(row, e.key);
                    const cell = r.cells[e.key];
                    if (cell.error) {
                      return (
                        <td key={e.key} className="muted small" title={cell.error}>
                          {tr('indisponible', 'unavailable')}
                        </td>
                      );
                    }
                    const wanted = draft[id];
                    if (wanted === undefined && cell.value === null) {
                      return (
                        <td key={e.key}>
                          <button type="button" className="btn btn--ghost btn--sm" title={cell.groupName ?? undefined} onClick={() => setCell(id, sourceValue ?? '')}>
                            {tr('+ créer', '+ create')}
                          </button>
                        </td>
                      );
                    }
                    const value = wanted ?? cell.value ?? '';
                    const dirty = value !== cell.value;
                    return (
                      <td key={e.key} className={dirty ? (cell.value === null ? 'row--added' : 'row--dirty') : ''} title={cell.groupName ?? undefined}>
                        <InlineValue value={value} original={cell.value ?? sourceValue} onChange={(v) => setCell(id, v)} />
                        {dirty && (
                          <span className="dup-cell__meta small">
                            {cell.value === null ? tr('à créer', 'to create') : tr('modifiée', 'modified')}
                            <button type="button" className="linkish linkish--inline" onClick={() => clearCell(id)}>
                              {cell.value === null ? tr('retirer', 'remove') : tr('annuler', 'undo')}
                            </button>
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </ChangeDialog>
  );
}
