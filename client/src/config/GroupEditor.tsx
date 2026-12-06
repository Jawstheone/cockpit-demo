import { useEffect, useMemo, useState } from 'react';
import { configApi } from '../api';
import { locale, tr } from '../i18n';
import { ChangeDialog } from './ChangeDialog';
import { ErrorBox, Modal, toError } from './Modal';
import type { ApplyResult, Change, GroupDetail, Intent, LibBrand } from './types';

const isBool = (v: string | null) => v !== null && /^(true|false)$/i.test(v.trim());

export function jsonError(value: string) {
  if (!/^\s*[[{]/.test(value)) return null;
  try {
    JSON.parse(value);
    return null;
  } catch {
    return tr('JSON invalide', 'Invalid JSON');
  }
}

export function InlineValue({ value, original, onChange }: { value: string; original: string | null; onChange: (v: string) => void }) {
  if (isBool(original) && isBool(value)) {
    return (
      <div className="segmented segmented--sm">
        {['true', 'false'].map((v) => (
          <button key={v} type="button" className={`segmented__item ${value.toLowerCase() === v ? 'is-on' : ''}`} onClick={() => onChange(v)}>
            {v}
          </button>
        ))}
      </div>
    );
  }
  return value.length > 70 || value.includes('\n') ? (
    <textarea className="input input--inline mono" rows={3} value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} />
  ) : (
    <input className="input input--inline mono" value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} />
  );
}

/**
 * Toutes les variables d'une librairie, modifiables sur place. Les modifications
 * s'accumulent localement, puis partent en un seul recapitulatif confirme.
 */
export function GroupEditor({
  groupId,
  brands,
  onClose,
  onApplied,
  onDuplicate,
  onDuplicateRow,
}: {
  groupId: number;
  brands: LibBrand[];
  onClose: () => void;
  onApplied: (r: ApplyResult) => void;
  onDuplicate?: (created: Change[]) => void;
  /** Absent si le groupe n'est lu par aucun stage. */
  onDuplicateRow?: (variableName: string) => void;
}) {
  const [group, setGroup] = useState<GroupDetail | null>(null);
  const [error, setError] = useState<{ message: string; steps: string[] } | null>(null);
  const [filter, setFilter] = useState('');
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [removed, setRemoved] = useState<string[]>([]);
  const [added, setAdded] = useState<{ name: string; value: string }[]>([]);

  useEffect(() => {
    configApi.group(groupId, true).then(setGroup, (err) => setError(toError(err)));
  }, [groupId]);

  const rows = useMemo(() => {
    const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return (group?.variables ?? []).filter((v) =>
      terms.every((t) => v.name.toLowerCase().includes(t) || (v.value ?? '').toLowerCase().includes(t)),
    );
  }, [group, filter]);

  if (!group) {
    return (
      <Modal title={tr('Librairie', 'Library')} onClose={onClose}>
        {error ? <ErrorBox error={error} /> : <p className="empty">{tr('Lecture…', 'Loading…')}</p>}
      </Modal>
    );
  }

  const readOnly = group.hasSecrets;
  const original = new Map(group.variables.map((v) => [v.name, v.value]));
  const changedSet = Object.fromEntries(Object.entries(edits).filter(([name, value]) => value !== original.get(name) && !removed.includes(name)));
  const addMap = Object.fromEntries(added.filter((a) => a.name.trim()).map((a) => [a.name.trim(), a.value]));
  const count = Object.keys(changedSet).length + removed.length + Object.keys(addMap).length;

  const invalid =
    [...Object.values(changedSet), ...Object.values(addMap)].map(jsonError).find(Boolean) ??
    (added.some((a) => !a.name.trim() && a.value) ? tr('Une nouvelle variable n’a pas de nom.', 'A new variable has no name.') : null) ??
    (new Set(added.map((a) => a.name.trim())).size !== added.length ? tr('Deux nouvelles variables ont le même nom.', 'Two new variables have the same name.') : null);

  const intent: Intent | null =
    readOnly || invalid || !count
      ? null
      : { op: 'editGroup', groupId: group.id, set: changedSet, remove: removed, add: addMap };

  const prefixHint = group.brandPrefix ? `${group.brandPrefix}:` : '';

  return (
    <ChangeDialog
      title={group.name}
      intent={intent}
      invalid={invalid}
      brands={brands}
      onClose={onClose}
      onApplied={onApplied}
      onDuplicate={onDuplicate}
      wide
    >
      <p className="muted small">
        {group.description || tr('Sans description', 'No description')} · {group.variables.length} variables
        {group.modifiedOn && tr(` · modifié le ${new Date(group.modifiedOn).toLocaleString(locale())}`, ` · modified on ${new Date(group.modifiedOn).toLocaleString(locale())}`)}
        {group.modifiedBy && tr(` par ${group.modifiedBy}`, ` by ${group.modifiedBy}`)}
      </p>
      {readOnly && (
        <div className="banner banner--warn">
          {tr(
            "Ce groupe contient une variable secrète : Azure ne renvoie pas sa valeur, une écriture l'effacerait. Lecture seule ici, à modifier dans le portail.",
            'This group contains a secret variable: Azure does not return its value, so a write would erase it. Read-only here; edit it in the portal.',
          )}
        </div>
      )}
      <div className="group-toolbar">
        <input className="input" placeholder={tr('Filtrer par nom ou valeur', 'Filter by name or value')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <span className={`tag ${count ? 'tag--warn' : ''}`}>{count > 1 ? tr(`${count} modifications en attente`, `${count} pending changes`) : tr(`${count} modification en attente`, `${count} pending change`)}</span>
      </div>

      <div className="table-wrap group-editor">
        <table className="table table--dense">
          <thead>
            <tr>
              <th>Variable</th>
              <th>{tr('Valeur', 'Value')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => {
              const isRemoved = removed.includes(v.name);
              const value = edits[v.name] ?? v.value ?? '';
              const dirty = !isRemoved && value !== v.value;
              return (
                <tr key={v.name} className={isRemoved ? 'row--removed' : dirty ? 'row--dirty' : ''}>
                  <td className="mono small var-name">{v.name}</td>
                  <td>
                    {v.isSecret ? (
                      <span className="muted mono">••••••</span>
                    ) : readOnly || isRemoved ? (
                      <span className="mono small value-cell">{v.value}</span>
                    ) : (
                      <InlineValue value={value} original={v.value} onChange={(next) => setEdits((e) => ({ ...e, [v.name]: next }))} />
                    )}
                  </td>
                  <td className="row-buttons">
                    {dirty && (
                      <button type="button" className="btn btn--ghost btn--sm" title={tr('Annuler la modification', 'Undo change')} onClick={() => setEdits(({ [v.name]: _, ...rest }) => rest)}>
                        ↺
                      </button>
                    )}
                    {onDuplicateRow && !v.isSecret && (
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        disabled={count > 0}
                        title={count ? tr('Applique ou annule d’abord les modifications en attente', 'Apply or discard pending changes first') : tr('Dupliquer vers d’autres environnements ou brands', 'Duplicate to other environments or brands')}
                        onClick={() => onDuplicateRow(v.name)}
                      >
                        {tr('Dupliquer…', 'Duplicate…')}
                      </button>
                    )}
                    {!readOnly && (
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => setRemoved((r) => (isRemoved ? r.filter((n) => n !== v.name) : [...r, v.name]))}
                      >
                        {isRemoved ? tr('Garder', 'Keep') : tr('Supprimer', 'Delete')}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {added.map((a, i) => (
              <tr key={`new-${i}`} className="row--added">
                <td>
                  <input
                    className="input input--inline mono"
                    placeholder={`${prefixHint}clientServerAppConfig.${tr('maCle', 'myKey')}`}
                    value={a.name}
                    onChange={(e) => setAdded((all) => all.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                    autoFocus
                  />
                </td>
                <td>
                  <input
                    className="input input--inline mono"
                    placeholder={tr('valeur', 'value')}
                    value={a.value}
                    onChange={(e) => setAdded((all) => all.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                  />
                </td>
                <td className="row-buttons">
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAdded((all) => all.filter((_, j) => j !== i))}>
                    {tr('Retirer', 'Remove')}
                  </button>
                </td>
              </tr>
            ))}
            {rows.length === 0 && !added.length && (
              <tr>
                <td colSpan={3} className="muted">
                  {tr('Aucune variable ne correspond.', 'No matching variable.')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {!readOnly && (
        <button type="button" className="btn btn--sm group-add" onClick={() => setAdded((all) => [...all, { name: prefixHint, value: '' }])}>
          {tr('+ Ajouter une variable', '+ Add a variable')}
        </button>
      )}
      <ErrorBox error={error} />
    </ChangeDialog>
  );
}
