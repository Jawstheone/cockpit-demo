import { useCallback, useEffect, useMemo, useState } from 'react';
import { configApi } from '../api';
import { ChangeDialog } from './ChangeDialog';
import { AddKeyDialog, DeleteKeyDialog, EditValueDialog } from './KeyDialogs';
import { DuplicateDialog } from './DuplicateDialog';
import { GroupEditor } from './GroupEditor';
import { KeyMatrix } from './KeyMatrix';
import { ReleaseDialog, SplitDialog } from './OpsDialogs';
import type { ApplyResult, Change, DuplicateSource, LibGroup, Matrix, Overview, PresentCell } from './types';

type Dialog =
  | { kind: 'edit'; cell: PresentCell; brandKey: string; env: string }
  | { kind: 'add'; initialKey: string }
  | { kind: 'duplicate'; sources: DuplicateSource[] }
  | { kind: 'delete' }
  | { kind: 'deleteGroup'; group: LibGroup }
  | { kind: 'group'; groupId: number }
  | { kind: 'split'; env: string }
  | { kind: 'release'; env: string; brands: string[] };

/** Environnement -> brands dont la config a change depuis la derniere release creee ici. */
type Pending = Record<string, string[]>;

const PENDING_PREF = 'cockpit.config.pending';
const SELECTED_PREF = 'cockpit.config.key';

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeStorage(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* confort uniquement */
  }
}

const LAYOUT: Record<string, { label: string; tone: string }> = {
  split: { label: 'découpé', tone: 'ok' },
  legacy: { label: 'groupe unique', tone: 'warn' },
  mixed: { label: 'mixte', tone: 'ko' },
  other: { label: 'non standard', tone: 'ko' },
  unknown: { label: 'illisible', tone: 'ko' },
};

export function ConfigPage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [matrix, setMatrix] = useState<Matrix | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(() => readStorage<string | null>(SELECTED_PREF, null));
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [pending, setPending] = useState<Pending>(() => readStorage<Pending>(PENDING_PREF, {}));
  const [showGroups, setShowGroups] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      setOverview(await configApi.overview(refresh));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadMatrix = useCallback(async (key: string | null, refresh = false) => {
    if (!key) return setMatrix(null);
    try {
      setMatrix(await configApi.matrix(key, refresh));
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    writeStorage(SELECTED_PREF, selectedKey);
    loadMatrix(selectedKey);
  }, [selectedKey, loadMatrix]);
  useEffect(() => writeStorage(PENDING_PREF, pending), [pending]);

  const refreshAll = async () => {
    await load(true);
    await loadMatrix(selectedKey, true);
  };

  const onApplied = (result: ApplyResult) => {
    setPending((current) => {
      const next = { ...current };
      for (const { env, brandKeys } of result.impact) next[env] = [...new Set([...(next[env] ?? []), ...brandKeys])];
      return next;
    });
    refreshAll();
  };

  const results = useMemo(() => {
    if (!overview) return [];
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return overview.keys.filter((k) => terms.every((t) => k.key.toLowerCase().includes(t))).slice(0, 40);
  }, [overview, query]);

  const libKey = overview?.keys.find((k) => k.key === selectedKey) ?? null;
  const brandName = (key: string) => overview?.brands.find((b) => b.key === key)?.name ?? key;
  const pendingEntries = Object.entries(pending).filter(([, keys]) => keys.length);

  if (!overview) {
    return (
      <main className="main">
        {error ? <div className="banner banner--error">{error}</div> : <p className="empty">Lecture des librairies Azure DevOps…</p>}
      </main>
    );
  }

  /** Variable d'un groupe -> cle, brand et environnement d'origine. */
  const sourceOf = (groupId: number, variableName: string): DuplicateSource => {
    const brand = overview.brands.find((b) => variableName.startsWith(`${b.prefix}:`));
    return {
      key: brand ? variableName.slice(brand.prefix.length + 1) : variableName,
      brandKey: brand?.key ?? null,
      env: overview.groups.find((g) => g.id === groupId)?.usedBy[0]?.env,
    };
  };
  const onDuplicate = (created: Change[]) =>
    setDialog({ kind: 'duplicate', sources: created.map((c) => sourceOf(c.groupId, c.variableName)) });

  const common = { brands: overview.brands, onClose: () => setDialog(null), onApplied, onDuplicate };

  return (
    <main className="main">
      {error && <div className="banner banner--error">{error}</div>}
      {overview.brands
        .filter((b) => b.error)
        .map((b) => (
          <div key={b.key} className="banner banner--warn">
            {b.name} : {b.error}
          </div>
        ))}

      {pendingEntries.length > 0 && (
        <section className="card card--pending">
          <header className="card__head">
            <h2>À appliquer par une nouvelle release</h2>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setPending({})}>
              Oublier
            </button>
          </header>
          <p className="muted small">
            La configuration a changé, mais les releases existantes gardent leurs anciennes valeurs.
          </p>
          <ul className="pending">
            {pendingEntries.map(([env, keys]) => (
              <li key={env}>
                <strong>{env}</strong>
                <span className="muted">
                  {keys.length === overview.brands.length ? `les ${keys.length} brands` : keys.map(brandName).join(', ')}
                </span>
                <button type="button" className="btn btn--primary btn--sm" onClick={() => setDialog({ kind: 'release', env, brands: keys })}>
                  Créer les releases…
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <header className="card__head">
          <h2>Librairies</h2>
          <span className="muted small">
            {overview.groupPrefix}* · lues le {new Date(overview.loadedAt).toLocaleTimeString('fr-FR')}
          </span>
        </header>
        <div className="envs">
          {overview.environments.map((env) => {
            const layout = LAYOUT[env.layout] ?? LAYOUT.unknown;
            const base = `${overview.groupPrefix}${env.key}`;
            const linked = overview.groups
              .filter((g) => g.usedBy.some((u) => u.env === env.key))
              .sort((a, b) => Number(b.name.endsWith('-Global')) - Number(a.name.endsWith('-Global')) || a.name.localeCompare(b.name));
            return (
              <div key={env.key} className="env">
                <div>
                  <strong>{env.key}</strong> <span className="muted small">stage {env.stage}</span>
                </div>
                <span className={`tag tag--${layout.tone}`}>{layout.label}</span>
                <div className="libchips">
                  {linked.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      className={`libchip ${g.name.endsWith('-Global') ? 'libchip--global' : ''}`}
                      title={`${g.name} · ${g.variableCount} variables`}
                      onClick={() => setDialog({ kind: 'group', groupId: g.id })}
                    >
                      {g.name === base ? g.name : g.name.startsWith(`${base}-`) ? g.name.slice(base.length + 1) : g.name}
                      <span className="libchip__count">{g.variableCount}</span>
                    </button>
                  ))}
                </div>
                {env.layout !== 'split' && (
                  <button type="button" className="btn btn--sm" onClick={() => setDialog({ kind: 'split', env: env.key })}>
                    Découper…
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <div className="row-actions">
          <button type="button" className="btn btn--sm" onClick={() => setDialog({ kind: 'release', env: overview.environments[0]?.key ?? 'Dev', brands: [] })}>
            Créer des releases…
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setShowGroups((s) => !s)}>
            {showGroups ? 'Masquer les groupes' : `Voir les ${overview.groups.length} groupes`}
          </button>
          <button type="button" className="btn btn--ghost btn--sm" onClick={refreshAll} disabled={loading}>
            {loading ? 'Actualisation…' : 'Actualiser'}
          </button>
        </div>
        {showGroups && (
          <GroupsTable
            groups={overview.groups}
            onOpen={(group) => setDialog({ kind: 'group', groupId: group.id })}
            onDelete={(group) => setDialog({ kind: 'deleteGroup', group })}
          />
        )}
      </section>

      <section className="card">
        <header className="card__head">
          <h2>Clé</h2>
          <button type="button" className="btn btn--sm" onClick={() => setDialog({ kind: 'add', initialKey: '' })}>
            + Ajouter une clé
          </button>
        </header>
        <div className="search">
          <input
            className="input mono"
            placeholder={`Rechercher parmi ${overview.keys.length} clés (ex. enableStayConfigurator)`}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSearching(true);
            }}
            onFocus={() => setSearching(true)}
          />
          {searching && query && (
            <ul className="search__results">
              {results.length === 0 && <li className="muted">Aucune clé ne correspond.</li>}
              {results.map((k) => (
                <li key={k.key}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedKey(k.key);
                      setQuery(k.key);
                      setSearching(false);
                    }}
                  >
                    <span className="mono">{k.key}</span>
                    <span className="search__meta">
                      {k.globalEnvs.length > 0 && <span className="origin origin--global">commun</span>}
                      {k.brandKeys.length > 0 && <span className="origin origin--brand">spécifique ×{k.brandKeys.length}</span>}
                      <span className="muted small">
                        {k.envs.length}/{overview.environments.length} env
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {selectedKey && (
        <section className="card">
          <header className="card__head">
            <h2 className="mono">{selectedKey}</h2>
            <div className="row-actions row-actions--tight">
              <button type="button" className="btn btn--sm" onClick={() => setDialog({ kind: 'duplicate', sources: [{ key: selectedKey }] })}>
                Dupliquer…
              </button>
              <button type="button" className="btn btn--sm" disabled={!libKey} onClick={() => setDialog({ kind: 'delete' })}>
                Supprimer…
              </button>
            </div>
          </header>
          {!libKey && <p className="warn-inline">Cette clé n'existe plus dans les groupes lus par les pipelines.</p>}
          {matrix?.key === selectedKey ? (
            <KeyMatrix
              matrix={matrix}
              envs={overview.environments}
              brands={overview.brands}
              onEdit={(cell, brandKey, env) => setDialog({ kind: 'edit', cell, brandKey, env })}
            />
          ) : (
            <p className="empty">Lecture…</p>
          )}
          <p className="muted small legend">
            Clic sur une valeur pour la modifier. <span className="cell--diff legend__swatch" /> diffère de la majorité
            de la colonne. « doublon » : la clé existe en commun et en spécifique, la valeur affichée est celle qui
            s'applique.
          </p>
        </section>
      )}

      {dialog?.kind === 'edit' && (
        <EditValueDialog
          {...common}
          cell={dialog.cell}
          env={dialog.env}
          matrixKey={selectedKey ?? ''}
          brand={overview.brands.find((b) => b.key === dialog.brandKey)!}
        />
      )}
      {dialog?.kind === 'add' && <AddKeyDialog {...common} envs={overview.environments} initialKey={dialog.initialKey} />}
      {dialog?.kind === 'delete' && libKey && <DeleteKeyDialog {...common} envs={overview.environments} libKey={libKey} />}
      {dialog?.kind === 'deleteGroup' && (
        <ChangeDialog {...common} title={`Supprimer ${dialog.group.name}`} intent={{ op: 'deleteGroup', groupId: dialog.group.id }}>
          <p>
            Vérifie dans toutes les release pipelines du projet que plus aucun stage ne lit{' '}
            <strong className="mono">{dialog.group.name}</strong>, puis affiche le récapitulatif.
          </p>
        </ChangeDialog>
      )}
      {dialog?.kind === 'group' && (
        <GroupEditor
          {...common}
          groupId={dialog.groupId}
          onDuplicateRow={
            overview.groups.find((g) => g.id === dialog.groupId)?.usedBy.length
              ? (name) => setDialog({ kind: 'duplicate', sources: [sourceOf(dialog.groupId, name)] })
              : undefined
          }
        />
      )}
      {dialog?.kind === 'duplicate' && (
        <DuplicateDialog
          sources={dialog.sources}
          envs={overview.environments}
          brands={overview.brands}
          onClose={common.onClose}
          onApplied={onApplied}
        />
      )}
      {dialog?.kind === 'split' && <SplitDialog env={dialog.env} onClose={() => setDialog(null)} onDone={refreshAll} />}
      {dialog?.kind === 'release' && (
        <ReleaseDialog
          envs={overview.environments}
          brands={overview.brands}
          initialEnv={dialog.env}
          initialBrands={dialog.brands}
          onClose={() => setDialog(null)}
          onDone={(env, okKeys) =>
            setPending((current) => ({ ...current, [env]: (current[env] ?? []).filter((k) => !okKeys.includes(k)) }))
          }
        />
      )}
    </main>
  );
}

function GroupsTable({
  groups,
  onOpen,
  onDelete,
}: {
  groups: LibGroup[];
  onOpen: (g: LibGroup) => void;
  onDelete: (g: LibGroup) => void;
}) {
  return (
    <div className="table-wrap groups">
      <table className="table table--dense">
        <thead>
          <tr>
            <th>Groupe</th>
            <th>Variables</th>
            <th>Lu par</th>
            <th>Modifié</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.id}>
              <td className="small" title={g.description}>
                <button type="button" className="linkish linkish--inline mono" onClick={() => onOpen(g)}>
                  {g.name}
                </button>
                {g.hasSecrets && <span className="tag tag--warn"> secrets</span>}
              </td>
              <td>{g.variableCount}</td>
              <td>
                {g.usedBy.length ? (
                  <span className="tag tag--ok">{g.usedBy.length} stage(s)</span>
                ) : (
                  <span className="tag tag--warn">non lié</span>
                )}
              </td>
              <td className="muted small">
                {g.modifiedOn ? new Date(g.modifiedOn).toLocaleDateString('fr-FR') : '—'}
                {g.modifiedBy ? ` · ${g.modifiedBy}` : ''}
              </td>
              <td>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  disabled={g.usedBy.length > 0}
                  title={g.usedBy.length ? 'Encore lu par une pipeline' : undefined}
                  onClick={() => onDelete(g)}
                >
                  Supprimer…
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
