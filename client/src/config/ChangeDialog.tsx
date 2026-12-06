import { useState, type ReactNode } from 'react';
import { configApi } from '../api';
import { ErrorBox, Modal, Steps, toError } from './Modal';
import type { ApplyResult, Change, Intent, LibBrand, Plan } from './types';

/**
 * Parcours commun a toute ecriture : formulaire -> recapitulatif calcule par le
 * serveur (popin de confirmation) -> application -> resultat.
 * Le serveur recalcule le plan au moment d'appliquer et refuse s'il a change.
 */
export function ChangeDialog({
  title,
  intent,
  invalid,
  brands,
  children,
  onClose,
  onApplied,
  onDuplicate,
  wide = false,
}: {
  wide?: boolean;
  title: string;
  /** null tant que le formulaire n'est pas valide. */
  intent: Intent | null;
  invalid?: string | null;
  brands: LibBrand[];
  children?: ReactNode;
  onClose: () => void;
  onApplied: (result: ApplyResult) => void;
  /** Propose, apres un ajout, de dupliquer les variables creees. */
  onDuplicate?: (created: Change[]) => void;
}) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [result, setResult] = useState<ApplyResult | null>(null);
  const [error, setError] = useState<{ message: string; steps: string[] } | null>(null);
  const [busy, setBusy] = useState(false);

  const review = async () => {
    if (!intent) return;
    setBusy(true);
    setError(null);
    try {
      setPlan(await configApi.plan(intent));
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    setError(null);
    try {
      const applied = await configApi.apply(plan);
      setResult(applied);
      onApplied(applied);
    } catch (err) {
      const e = toError(err);
      setError(e);
      // Une partie a pu etre ecrite : on le signale a la page pour qu'elle relise.
      if (e.steps.length) onApplied({ ok: false, steps: e.steps, impact: plan.impact });
    } finally {
      setBusy(false);
    }
  };

  const created = plan?.changes.filter((c) => c.action === 'add') ?? [];

  const footer = result ? (
    <>
      {onDuplicate && created.length > 0 && (
        <button type="button" className="btn" onClick={() => onDuplicate(created)}>
          Dupliquer vers d'autres envs / brands…
        </button>
      )}
      <button type="button" className="btn btn--primary" onClick={onClose}>
        Fermer
      </button>
    </>
  ) : plan ? (
    <>
      <button type="button" className="btn btn--ghost" onClick={() => setPlan(null)} disabled={busy}>
        Retour
      </button>
      <button type="button" className="btn btn--primary" onClick={apply} disabled={busy}>
        {busy ? 'Application…' : 'Confirmer'}
      </button>
    </>
  ) : (
    <>
      <button type="button" className="btn btn--ghost" onClick={onClose}>
        Annuler
      </button>
      <button type="button" className="btn btn--primary" onClick={review} disabled={busy || !intent}>
        {busy ? 'Calcul…' : 'Voir le récapitulatif'}
      </button>
    </>
  );

  return (
    <Modal title={plan ? plan.title : title} onClose={onClose} footer={footer} wide={wide || !!plan}>
      {!plan && children}
      {!plan && invalid && <p className="warn-inline">{invalid}</p>}
      {plan && !result && <PlanView plan={plan} brands={brands} />}
      {result && (
        <>
          <p className="ok-inline">Appliqué et vérifié.</p>
          <Steps steps={result.steps} />
          {result.impact.length > 0 && (
            <p className="notice-inline">
              Les valeurs ne s'appliquent qu'à une <strong>nouvelle release</strong> : utilise le bandeau
              « À appliquer » de la page.
            </p>
          )}
        </>
      )}
      <ErrorBox error={error} />
    </Modal>
  );
}

const ACTION_LABEL = { update: 'modifiée', add: 'ajoutée', delete: 'supprimée' } as const;

export function PlanView({ plan, brands }: { plan: Plan; brands: LibBrand[] }) {
  const name = (key: string) => brands.find((b) => b.key === key)?.name ?? key;
  return (
    <div className="plan">
      {plan.groupDelete && (
        <p>
          Le groupe <strong className="mono">{plan.groupDelete.groupName}</strong> ({plan.groupDelete.variableCount}{' '}
          variables) va être <strong className="ko">supprimé</strong>. Aucune release pipeline ne le lit ; une
          sauvegarde JSON est écrite dans <code>backups/</code> avant la suppression.
        </p>
      )}

      {plan.changes.length > 0 && (
        <div className="table-wrap">
          <table className="table table--dense">
            <thead>
              <tr>
                <th>Groupe</th>
                <th>Variable</th>
                <th>Avant</th>
                <th>Après</th>
              </tr>
            </thead>
            <tbody>
              {plan.changes.map((c) => (
                <tr key={`${c.groupId}|${c.variableName}`}>
                  <td className="mono small">{c.groupName}</td>
                  <td className="mono small">
                    {c.variableName} <span className={`tag tag--${c.action === 'delete' ? 'ko' : c.action === 'add' ? 'ok' : 'warn'}`}>{ACTION_LABEL[c.action]}</span>
                  </td>
                  <td className="mono small value-cell">{c.before ?? <span className="muted">—</span>}</td>
                  <td className="mono small value-cell">{c.after ?? <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {plan.impact.length > 0 && (
        <div className="impact">
          <strong>Touché :</strong>
          <ul>
            {plan.impact.map((i) => (
              <li key={i.env}>
                <strong>{i.env}</strong> —{' '}
                {i.brandKeys.length === brands.length ? `les ${brands.length} brands` : i.brandKeys.map(name).join(', ')}
              </li>
            ))}
          </ul>
        </div>
      )}

      {plan.warnings.map((w) => (
        <p key={w} className="warn-inline">
          {w}
        </p>
      ))}

      <p className="notice-inline">
        Rien n'est déployé ici : les releases existantes gardent leurs anciennes valeurs. Il faudra créer une
        nouvelle release.
      </p>
    </div>
  );
}
