import { useMemo, useState } from 'react';
import { ChangeDialog } from './ChangeDialog';
import type { ApplyResult, Change, Intent, LibBrand, LibEnv, LibKey, PresentCell, Scope } from './types';

const isBool = (v: string | null) => v !== null && /^(true|false)$/i.test(v.trim());
const looksJson = (v: string) => /^\s*[[{]/.test(v);

function jsonError(value: string) {
  if (!looksJson(value)) return null;
  try {
    JSON.parse(value);
    return null;
  } catch (err) {
    return `JSON invalide : ${(err as Error).message}`;
  }
}

function ValueInput({ value, onChange, bool }: { value: string; onChange: (v: string) => void; bool: boolean }) {
  if (bool) {
    return (
      <div className="segmented">
        {['true', 'false'].map((v) => (
          <button
            key={v}
            type="button"
            className={`segmented__item ${value.toLowerCase() === v ? 'is-on' : ''}`}
            onClick={() => onChange(v)}
          >
            {v}
          </button>
        ))}
      </div>
    );
  }
  return (
    <textarea
      className="input mono"
      rows={Math.min(8, Math.max(1, Math.ceil(value.length / 70)))}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      spellCheck={false}
    />
  );
}

type Common = { brands: LibBrand[]; onClose: () => void; onApplied: (r: ApplyResult) => void; onDuplicate?: (created: Change[]) => void };

/* ------------------------------ Modifier ------------------------------ */

export function EditValueDialog({
  cell,
  brand,
  env,
  matrixKey,
  ...common
}: Common & { cell: PresentCell; brand: LibBrand; env: string; matrixKey: string }) {
  const [value, setValue] = useState(cell.value ?? '');
  const [asText, setAsText] = useState(false);
  const bool = isBool(cell.value) && !asText;
  const invalid = cell.isSecret ? 'Variable secrète : à modifier dans le portail Azure.' : jsonError(value);
  const intent: Intent | null =
    invalid || value === cell.value
      ? null
      : { op: 'set', groupId: cell.groupId, variableName: cell.variableName, value };

  return (
    <ChangeDialog title={`${matrixKey} — ${brand.name} · ${env}`} intent={intent} invalid={invalid} {...common}>
      <dl className="facts">
        <dt>Groupe</dt>
        <dd className="mono">{cell.groupName}</dd>
        <dt>Variable</dt>
        <dd className="mono">{cell.variableName}</dd>
        <dt>Portée</dt>
        <dd>
          {cell.origin === 'global' ? (
            <span className="warn">Commune : la modifier touche toutes les brands qui lisent ce groupe en {env}.</span>
          ) : (
            <>Spécifique à {brand.name}, en {env} uniquement.</>
          )}
        </dd>
        {cell.shadowed.length > 0 && (
          <>
            <dt>Aussi définie</dt>
            <dd>
              {cell.shadowed.map((h) => (
                <div key={`${h.groupId}|${h.variableName}`} className="small">
                  <span className="mono">{h.groupName}</span> : <span className="mono">{h.value}</span>{' '}
                  <span className="muted">(ignorée ici)</span>
                </div>
              ))}
            </dd>
          </>
        )}
      </dl>
      <label className="field">
        <span className="field__label">
          Nouvelle valeur
          {isBool(cell.value) && (
            <button type="button" className="linkish linkish--inline" onClick={() => setAsText((t) => !t)}>
              {asText ? 'interrupteur' : 'saisie libre'}
            </button>
          )}
        </span>
        <ValueInput value={value} onChange={setValue} bool={bool} />
      </label>
    </ChangeDialog>
  );
}

/* ------------------------------ Ajouter ------------------------------ */

function BrandChecks({
  brands,
  selected,
  onChange,
}: {
  brands: LibBrand[];
  selected: string[];
  onChange: (keys: string[]) => void;
}) {
  const all = selected.length === brands.length;
  return (
    <div className="checks">
      <label className="check check--all">
        <input type="checkbox" checked={all} onChange={() => onChange(all ? [] : brands.map((b) => b.key))} />
        Toutes
      </label>
      {brands.map((b) => (
        <label key={b.key} className="check">
          <input
            type="checkbox"
            checked={selected.includes(b.key)}
            onChange={() =>
              onChange(selected.includes(b.key) ? selected.filter((k) => k !== b.key) : [...selected, b.key])
            }
          />
          <span className="brand__dot" style={{ background: b.color ?? 'var(--text-muted)' }} />
          {b.name}
        </label>
      ))}
    </div>
  );
}

function EnvChecks({ envs, selected, onChange }: { envs: LibEnv[]; selected: string[]; onChange: (e: string[]) => void }) {
  return (
    <div className="checks">
      {envs.map((e) => (
        <label key={e.key} className="check">
          <input
            type="checkbox"
            checked={selected.includes(e.key)}
            onChange={() => onChange(selected.includes(e.key) ? selected.filter((k) => k !== e.key) : [...selected, e.key])}
          />
          {e.key}
        </label>
      ))}
    </div>
  );
}

function ScopeChoice({ scope, onChange }: { scope: Scope; onChange: (s: Scope) => void }) {
  return (
    <div className="segmented">
      <button type="button" className={`segmented__item ${scope === 'global' ? 'is-on' : ''}`} onClick={() => onChange('global')}>
        Commune (groupe Global)
      </button>
      <button type="button" className={`segmented__item ${scope === 'brand' ? 'is-on' : ''}`} onClick={() => onChange('brand')}>
        Spécifique (groupe de la brand)
      </button>
    </div>
  );
}

export function AddKeyDialog({
  envs,
  initialKey = '',
  ...common
}: Common & { envs: LibEnv[]; initialKey?: string }) {
  const [key, setKey] = useState(initialKey);
  const [scope, setScope] = useState<Scope>('global');
  const [brandKeys, setBrandKeys] = useState<string[]>([]);
  const [envKeys, setEnvKeys] = useState<string[]>(envs.map((e) => e.key));
  const [perEnv, setPerEnv] = useState(false);
  const [value, setValue] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});

  const prefixes = common.brands.map((b) => `${b.prefix}:`);
  const trimmed = key.trim();
  const invalid = !trimmed
    ? null
    : /\s/.test(trimmed)
      ? 'Pas d’espace dans le nom de clé.'
      : prefixes.some((p) => trimmed.startsWith(p))
        ? 'N’écris pas le préfixe : choisis « Spécifique » et les brands.'
        : scope === 'brand' && !brandKeys.length
          ? 'Choisis au moins une brand.'
          : !envKeys.length
            ? 'Choisis au moins un environnement.'
            : (perEnv ? envKeys.map((e) => jsonError(values[e] ?? '')).find(Boolean) : jsonError(value)) ?? null;

  const intent: Intent | null =
    !trimmed || invalid
      ? null
      : {
          op: 'add',
          key: trimmed,
          scope,
          brandKeys: scope === 'brand' ? brandKeys : undefined,
          values: Object.fromEntries(envKeys.map((e) => [e, perEnv ? (values[e] ?? '') : value])),
        };

  return (
    <ChangeDialog title="Ajouter une clé" intent={intent} invalid={invalid} {...common}>
      <label className="field">
        <span className="field__label">Nom de la clé (sans préfixe de brand)</span>
        <input className="input mono" value={key} onChange={(e) => setKey(e.target.value)} placeholder="clientServerAppConfig.featureToggles.maCle" autoFocus />
      </label>
      <div className="field">
        <span className="field__label">Portée</span>
        <ScopeChoice scope={scope} onChange={setScope} />
      </div>
      {scope === 'brand' && (
        <div className="field">
          <span className="field__label">Brands (une variable « prefixe:clé » par brand)</span>
          <BrandChecks brands={common.brands} selected={brandKeys} onChange={setBrandKeys} />
        </div>
      )}
      <div className="field">
        <span className="field__label">Environnements</span>
        <EnvChecks envs={envs} selected={envKeys} onChange={setEnvKeys} />
      </div>
      <label className="check">
        <input type="checkbox" checked={perEnv} onChange={() => setPerEnv((p) => !p)} />
        Une valeur différente par environnement
      </label>
      {perEnv ? (
        envKeys.map((e) => (
          <label key={e} className="field">
            <span className="field__label">{e}</span>
            <ValueInput value={values[e] ?? ''} onChange={(v) => setValues((all) => ({ ...all, [e]: v }))} bool={false} />
          </label>
        ))
      ) : (
        <label className="field">
          <span className="field__label">Valeur</span>
          <ValueInput value={value} onChange={setValue} bool={false} />
        </label>
      )}
    </ChangeDialog>
  );
}

/* ------------------------------ Supprimer ------------------------------ */

export function DeleteKeyDialog({ envs, libKey, ...common }: Common & { envs: LibEnv[]; libKey: LibKey }) {
  const initialScope: Scope = libKey.globalEnvs.length ? 'global' : 'brand';
  const [scope, setScope] = useState<Scope>(initialScope);
  const [brandKeys, setBrandKeys] = useState<string[]>(libKey.brandKeys);
  const [envKeys, setEnvKeys] = useState<string[]>(envs.map((e) => e.key));

  const invalid = scope === 'brand' && !brandKeys.length ? 'Choisis au moins une brand.' : !envKeys.length ? 'Choisis au moins un environnement.' : null;
  const intent = useMemo<Intent | null>(
    () =>
      invalid
        ? null
        : { op: 'delete', key: libKey.key, scope, brandKeys: scope === 'brand' ? brandKeys : undefined, envs: envKeys },
    [invalid, libKey.key, scope, brandKeys, envKeys],
  );

  return (
    <ChangeDialog title={`Supprimer ${libKey.key}`} intent={intent} invalid={invalid} {...common}>
      <div className="field">
        <span className="field__label">Quelle variable</span>
        <ScopeChoice scope={scope} onChange={setScope} />
        <span className="muted small">
          {scope === 'global'
            ? `Commune : présente en ${libKey.globalEnvs.join(', ') || 'aucun environnement'}.`
            : `Spécifique : présente pour ${libKey.brandKeys.length} brand(s).`}
        </span>
      </div>
      {scope === 'brand' && (
        <div className="field">
          <span className="field__label">Brands</span>
          <BrandChecks brands={common.brands} selected={brandKeys} onChange={setBrandKeys} />
        </div>
      )}
      <div className="field">
        <span className="field__label">Environnements</span>
        <EnvChecks envs={envs} selected={envKeys} onChange={setEnvKeys} />
      </div>
    </ChangeDialog>
  );
}
