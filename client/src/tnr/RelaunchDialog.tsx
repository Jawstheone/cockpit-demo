import { useState } from 'react';
import { tnrApi } from '../api';
import { Modal } from '../config/Modal';
import { duration } from './format';
import type { PipelineCard, RelaunchResult } from './types';

/** Confirmation avant de relancer un pipeline TNR : la seule action d'ecriture de l'onglet. */
export function RelaunchDialog({ card, onClose, onDone }: { card: PipelineCard; onClose: () => void; onDone: (result: RelaunchResult) => void }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const last = card.last;
  const usual = last?.startedAt && last.finishedAt ? Date.parse(last.finishedAt) - Date.parse(last.startedAt) : null;

  const confirm = async () => {
    setSending(true);
    setError(null);
    try {
      onDone(await tnrApi.relaunch(card.label));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSending(false);
    }
  };

  return (
    <Modal
      title={`Relancer ${card.label} ?`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose} disabled={sending}>
            Annuler
          </button>
          <button type="button" className="btn btn--sm" onClick={() => void confirm()} disabled={sending} autoFocus>
            {sending ? 'Lancement…' : 'Relancer'}
          </button>
        </>
      }
    >
      <div className="tnr-relaunch small">
        <p>
          Un nouveau run du pipeline <strong>{card.name}</strong> sera lancé dans Azure DevOps, comme « Run pipeline »
          {last ? (
            <>
              , sur la branche <strong>{last.branch}</strong> (celle du dernier run)
            </>
          ) : null}
          . Tous les jobs sont rejoués.
        </p>
        {usual !== null && <p className="muted">Durée du dernier run : {duration(usual)}.</p>}
        {card.label === 'PROD' && <p className="banner banner--warn">Ces tests tournent contre le site de production.</p>}
        {error && <p className="banner banner--error">{error}</p>}
      </div>
    </Modal>
  );
}
