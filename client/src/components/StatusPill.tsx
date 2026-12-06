import type { BrandStatus } from '../types';

export const STATUS_LABEL: Record<BrandStatus, string> = {
  pending: 'En attente',
  triggering: 'Déclenchement',
  queued: 'En file',
  deploying: 'Déploiement',
  deployed: 'Déployé',
  checking: 'Vérification',
  up: 'UP',
  failed: 'Échec',
  skipped: 'Ignoré',
};

const TONE: Record<BrandStatus, string> = {
  pending: 'idle',
  triggering: 'busy',
  queued: 'busy',
  deploying: 'busy',
  deployed: 'busy',
  checking: 'busy',
  up: 'ok',
  failed: 'ko',
  skipped: 'muted',
};

const BUSY: BrandStatus[] = ['triggering', 'queued', 'deploying', 'deployed', 'checking'];

export function StatusPill({ status }: { status: BrandStatus }) {
  return (
    <span className={`pill pill--${TONE[status]}`}>
      {BUSY.includes(status) && <span className="pill__spinner" aria-hidden />}
      {status === 'up' && <span className="pill__dot" aria-hidden />}
      {STATUS_LABEL[status]}
    </span>
  );
}

/** Stepper 4 etapes : declenchement, deploiement, health check, UP. */
const STEPS: { key: string; label: string; reached: BrandStatus[] }[] = [
  { key: 'trigger', label: 'Déclenché', reached: ['queued', 'deploying', 'deployed', 'checking', 'up'] },
  { key: 'deploy', label: 'Déployé', reached: ['deployed', 'checking', 'up'] },
  { key: 'check', label: 'Vérifié', reached: ['up'] },
];

export function Stepper({ status }: { status: BrandStatus }) {
  if (status === 'skipped') return <span className="stepper stepper--empty">—</span>;
  const failed = status === 'failed';
  return (
    <span className="stepper" role="img" aria-label={STATUS_LABEL[status]}>
      {STEPS.map((step) => {
        const done = step.reached.includes(status);
        const active =
          !done &&
          !failed &&
          ((step.key === 'trigger' && status === 'triggering') ||
            (step.key === 'deploy' && ['queued', 'deploying'].includes(status)) ||
            (step.key === 'check' && status === 'checking'));
        return (
          <span
            key={step.key}
            className={`stepper__seg ${done ? 'is-done' : ''} ${active ? 'is-active' : ''} ${
              failed && !done ? 'is-failed' : ''
            }`}
            title={step.label}
          />
        );
      })}
    </span>
  );
}
