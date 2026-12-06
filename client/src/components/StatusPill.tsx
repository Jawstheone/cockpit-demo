import type { BrandStatus } from '../types';
import { tr } from '../i18n';

export const statusLabel = (): Record<BrandStatus, string> => ({
  pending: tr('En attente', 'Pending'),
  triggering: tr('Déclenchement', 'Triggering'),
  queued: tr('En file', 'Queued'),
  deploying: tr('Déploiement', 'Deploying'),
  deployed: tr('Déployé', 'Deployed'),
  checking: tr('Vérification', 'Checking'),
  up: 'UP',
  failed: tr('Échec', 'Failed'),
  skipped: tr('Ignoré', 'Skipped'),
});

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
      {statusLabel()[status]}
    </span>
  );
}

/** Stepper 4 etapes : declenchement, deploiement, health check, UP. */
const steps = (): { key: string; label: string; reached: BrandStatus[] }[] => [
  { key: 'trigger', label: tr('Déclenché', 'Triggered'), reached: ['queued', 'deploying', 'deployed', 'checking', 'up'] },
  { key: 'deploy', label: tr('Déployé', 'Deployed'), reached: ['deployed', 'checking', 'up'] },
  { key: 'check', label: tr('Vérifié', 'Checked'), reached: ['up'] },
];

export function Stepper({ status }: { status: BrandStatus }) {
  if (status === 'skipped') return <span className="stepper stepper--empty">—</span>;
  const failed = status === 'failed';
  return (
    <span className="stepper" role="img" aria-label={statusLabel()[status]}>
      {steps().map((step) => {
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
