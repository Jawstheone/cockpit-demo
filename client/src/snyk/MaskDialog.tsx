import { useEffect, useState } from 'react';
import { snykApi } from '../api';
import { ErrorBox, Modal, toError } from '../config/Modal';
import { SEVERITY_LABEL, formatDate } from './format';
import type { IssueView, MaskRow } from './types';

const AUTHOR_PREF = 'cockpit.snyk.author';

export function readAuthor(): string {
  try {
    return localStorage.getItem(AUTHOR_PREF) ?? '';
  } catch {
    return '';
  }
}

function saveAuthor(author: string) {
  try {
    localStorage.setItem(AUTHOR_PREF, author);
  } catch {
    /* confort seulement */
  }
}

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** Masquer (ou demasquer) une issue dans l'outil. Snyk n'est pas modifie. */
export function MaskDialog({ issue, onClose, onDone }: { issue: IssueView; onClose: () => void; onDone: () => void }) {
  const masked = issue.displayState === 'masked';
  const [reason, setReason] = useState('');
  const [author, setAuthor] = useState(readAuthor);
  const [expires, setExpires] = useState(inDays(90));
  // Sans correctif Snyk, l'attente est le cas le plus utile : alerte Teams des qu'il sort.
  const [kind, setKind] = useState<'accepted' | 'awaiting_fix'>(issue.fixable ? 'accepted' : 'awaiting_fix');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; steps: string[] } | null>(null);
  const [history, setHistory] = useState<MaskRow[] | null>(null);

  useEffect(() => {
    snykApi.maskHistory(issue.id).then(setHistory, () => setHistory([]));
  }, [issue.id]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (masked) await snykApi.unmask(issue.id, author.trim());
      else await snykApi.mask(issue.id, { kind, reason: reason.trim(), author: author.trim(), expiresAt: kind === 'awaiting_fix' ? null : expires || null });
      saveAuthor(author.trim());
      onDone();
    } catch (err) {
      setError(toError(err));
      setBusy(false);
    }
  };

  const valid = author.trim() && (masked || reason.trim());

  return (
    <Modal
      title={masked ? 'Démasquer l’issue' : 'Masquer l’issue'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Annuler
          </button>
          <button type="button" className="btn btn--primary" onClick={submit} disabled={!valid || busy}>
            {busy ? '…' : masked ? 'Démasquer' : 'Masquer'}
          </button>
        </>
      }
    >
      <p style={{ margin: 0 }}>
        <span className={`sev sev--${issue.severity}`}>{SEVERITY_LABEL[issue.severity]}</span> <strong>{issue.title}</strong>
        <br />
        <span className="muted small">
          {issue.packageName ? `${issue.packageName}@${issue.packageVersion}` : issue.file} · {issue.projectName}
        </span>
      </p>
      <p className="muted small" style={{ margin: 0 }}>
        {masked
          ? 'L’issue redeviendra ouverte dans l’outil : compteurs, top et alertes Teams.'
          : 'L’issue sort des compteurs « ouvertes », du top et des alertes Teams, dans cet outil uniquement : elle reste ouverte dans Snyk.'}
      </p>
      {masked && issue.mask && (
        <div className="banner banner--info">
          <span>
            {issue.mask.kind === 'awaiting_fix' ? 'En attente d’un correctif depuis le' : 'Masquée le'} {formatDate(issue.mask.createdAt)} par <strong>{issue.mask.author}</strong>
            {issue.mask.expiresAt ? `, jusqu’au ${formatDate(issue.mask.expiresAt)}` : ', sans expiration'}
          </span>
          <span>« {issue.mask.reason} »</span>
        </div>
      )}
      {!masked && (
        <div className="mask-kinds" role="radiogroup" aria-label="Type de masquage">
          <label className={`mask-kind ${kind === 'awaiting_fix' ? 'is-on' : ''} ${issue.fixable ? 'is-disabled' : ''}`}>
            <input type="radio" name="mask-kind" checked={kind === 'awaiting_fix'} disabled={issue.fixable} onChange={() => setKind('awaiting_fix')} />
            <span>
              <strong>⏳ En attente d’un correctif</strong>
              <span className="muted small">
                {issue.fixable
                  ? 'Snyk propose déjà un correctif : à appliquer plutôt qu’attendre.'
                  : 'Pas de correctif aujourd’hui. Dès que Snyk en propose un, l’issue est démasquée et une alerte Teams « correctif disponible » part.'}
              </span>
            </span>
          </label>
          <label className={`mask-kind ${kind === 'accepted' ? 'is-on' : ''}`}>
            <input type="radio" name="mask-kind" checked={kind === 'accepted'} onChange={() => setKind('accepted')} />
            <span>
              <strong>Risque accepté</strong>
              <span className="muted small">Faux positif, code non exposé… Masquée jusqu’à l’expiration choisie.</span>
            </span>
          </label>
        </div>
      )}
      {!masked && (
        <label className="field">
          <span className="field__label">Motif</span>
          <textarea
            className="input"
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={kind === 'awaiting_fix' ? 'Ex. pas de version corrigée de qs compatible avec express 4' : 'Faux positif, code non exposé, correctif prévu au sprint…'}
            autoFocus
          />
        </label>
      )}
      <div className="field-row">
        <label className="field">
          <span className="field__label">Auteur</span>
          <input className="input" maxLength={80} value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Prénom Nom" />
        </label>
        {!masked && kind === 'accepted' && (
          <label className="field">
            <span className="field__label">Expire le (optionnel)</span>
            <input className="input" type="date" min={inDays(1)} value={expires} onChange={(e) => setExpires(e.target.value)} />
          </label>
        )}
      </div>
      <ErrorBox error={error} />
      {history && history.length > 0 && (
        <details>
          <summary className="small muted">Historique ({history.length})</summary>
          <ul className="small mask-history">
            {history.map((m) => (
              <li key={m.id}>
                {formatDate(m.createdAt)} · {m.author} : « {m.reason} »
                {m.removedAt ? ` — levé le ${formatDate(m.removedAt)} par ${m.removedBy}` : m.expiresAt ? ` — jusqu’au ${formatDate(m.expiresAt)}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Modal>
  );
}
