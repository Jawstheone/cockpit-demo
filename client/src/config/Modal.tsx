import { useEffect, type ReactNode } from 'react';
import { tr } from '../i18n';

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={title} onMouseDown={onClose}>
      <div className={`modal__panel ${wide ? 'modal__panel--wide' : ''}`} onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal__head">
          <h2>{title}</h2>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} aria-label={tr('Fermer', 'Close')}>
            ✕
          </button>
        </header>
        <div className="modal__body">{children}</div>
        {footer && <footer className="modal__foot">{footer}</footer>}
      </div>
    </div>
  );
}

export function ErrorBox({ error }: { error: { message: string; steps: string[] } | null }) {
  if (!error) return null;
  return (
    <div className="banner banner--error">
      <strong className="prewrap">{error.message}</strong>
      {error.steps.length > 0 && (
        <>
          <span>{tr("Déjà fait avant l'arrêt :", 'Already done before stopping:')}</span>
          <ul className="steps">
            {error.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function Steps({ steps }: { steps: string[] }) {
  return (
    <ul className="steps steps--ok">
      {steps.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ul>
  );
}

export function toError(err: unknown) {
  const e = err as Error & { steps?: string[] };
  return { message: e.message, steps: e.steps ?? [] };
}
