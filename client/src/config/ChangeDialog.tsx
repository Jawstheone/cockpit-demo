import { useState, type ReactNode } from 'react';
import { configApi } from '../api';
import { tr } from '../i18n';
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
          {tr("Dupliquer vers d'autres envs / brands…", 'Duplicate to other envs / brands…')}
        </button>
      )}
      <button type="button" className="btn btn--primary" onClick={onClose}>
        {tr('Fermer', 'Close')}
      </button>
    </>
  ) : plan ? (
    <>
      <button type="button" className="btn btn--ghost" onClick={() => setPlan(null)} disabled={busy}>
        {tr('Retour', 'Back')}
      </button>
      <button type="button" className="btn btn--primary" onClick={apply} disabled={busy}>
        {busy ? tr('Application…', 'Applying…') : tr('Confirmer', 'Confirm')}
      </button>
    </>
  ) : (
    <>
      <button type="button" className="btn btn--ghost" onClick={onClose}>
        {tr('Annuler', 'Cancel')}
      </button>
      <button type="button" className="btn btn--primary" onClick={review} disabled={busy || !intent}>
        {busy ? tr('Calcul…', 'Computing…') : tr('Voir le récapitulatif', 'Review summary')}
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
          <p className="ok-inline">{tr('Appliqué et vérifié.', 'Applied and verified.')}</p>
          <Steps steps={result.steps} />
          {result.impact.length > 0 && (
            <p className="notice-inline">
              {tr("Les valeurs ne s'appliquent qu'à une", 'Values only apply to a')} <strong>{tr('nouvelle release', 'new release')}</strong>
              {tr(' : utilise le bandeau « À appliquer » de la page.', ': use the "To apply" banner on the page.')}
            </p>
          )}
        </>
      )}
      <ErrorBox error={error} />
    </Modal>
  );
}

const actionLabel = () => ({ update: tr('modifiée', 'updated'), add: tr('ajoutée', 'added'), delete: tr('supprimée', 'deleted') }) as const;

export function PlanView({ plan, brands }: { plan: Plan; brands: LibBrand[] }) {
  const name = (key: string) => brands.find((b) => b.key === key)?.name ?? key;
  return (
    <div className="plan">
      {plan.groupDelete && (
        <p>
          {tr('Le groupe', 'The group')} <strong className="mono">{plan.groupDelete.groupName}</strong> ({plan.groupDelete.variableCount}{' '}
          variables) {tr('va être', 'will be')} <strong className="ko">{tr('supprimé', 'deleted')}</strong>.{' '}
          {tr('Aucune release pipeline ne le lit ; une sauvegarde JSON est écrite dans', 'No release pipeline reads it; a JSON backup is written to')} <code>backups/</code>{' '}
          {tr('avant la suppression.', 'before deletion.')}
        </p>
      )}

      {plan.changes.length > 0 && (
        <div className="table-wrap">
          <table className="table table--dense">
            <thead>
              <tr>
                <th>{tr('Groupe', 'Group')}</th>
                <th>Variable</th>
                <th>{tr('Avant', 'Before')}</th>
                <th>{tr('Après', 'After')}</th>
              </tr>
            </thead>
            <tbody>
              {plan.changes.map((c) => (
                <tr key={`${c.groupId}|${c.variableName}`}>
                  <td className="mono small">{c.groupName}</td>
                  <td className="mono small">
                    {c.variableName} <span className={`tag tag--${c.action === 'delete' ? 'ko' : c.action === 'add' ? 'ok' : 'warn'}`}>{actionLabel()[c.action]}</span>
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
          <strong>{tr('Touché :', 'Affected:')}</strong>
          <ul>
            {plan.impact.map((i) => (
              <li key={i.env}>
                <strong>{i.env}</strong> —{' '}
                {i.brandKeys.length === brands.length ? tr(`les ${brands.length} brands`, `all ${brands.length} brands`) : i.brandKeys.map(name).join(', ')}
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
        {tr(
          "Rien n'est déployé ici : les releases existantes gardent leurs anciennes valeurs. Il faudra créer une nouvelle release.",
          'Nothing is deployed here: existing releases keep their old values. A new release will be needed.',
        )}
      </p>
    </div>
  );
}
