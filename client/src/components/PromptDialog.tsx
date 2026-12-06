import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal } from '../config/Modal';
import { tr } from '../i18n';

/** Prompt genere par le serveur, a copier ou telecharger pour Claude Code (onglets Snyk et TNR). */
export function PromptDialog<T extends { text: string; filename: string }>({
  title,
  loadKey,
  load,
  intro,
  onClose,
}: {
  title: string;
  /** Change quand le prompt demande change (le chargement est relance). */
  loadKey: string;
  load: () => Promise<T>;
  /** Contexte affiche au-dessus du texte. */
  intro: (prompt: T) => ReactNode;
  onClose: () => void;
}) {
  const [prompt, setPrompt] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const loader = useRef(load);
  loader.current = load;

  useEffect(() => {
    let stale = false;
    setPrompt(null);
    setError(null);
    loader.current().then(
      (p) => !stale && setPrompt(p),
      (err: Error) => !stale && setError(err.message),
    );
    return () => {
      stale = true;
    };
  }, [loadKey]);

  const copy = async () => {
    if (!prompt) return;
    try {
      await navigator.clipboard.writeText(prompt.text);
    } catch {
      // Presse-papiers refuse (http non local, permission) : selection pour Cmd/Ctrl+C.
      area.current?.select();
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const download = () => {
    if (!prompt) return;
    const url = URL.createObjectURL(new Blob([prompt.text], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = prompt.filename;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Modal
      title={title}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            {tr('Fermer', 'Close')}
          </button>
          <button type="button" className="btn" onClick={download} disabled={!prompt}>
            {tr('Télécharger .md', 'Download .md')}
          </button>
          <button type="button" className="btn btn--primary" onClick={copy} disabled={!prompt}>
            {copied ? tr('Copié ✓', 'Copied ✓') : tr('Copier', 'Copy')}
          </button>
        </>
      }
    >
      {error && <div className="banner banner--error">{error}</div>}
      {!prompt && !error && <p className="empty">{tr('Génération…', 'Generating…')}</p>}
      {prompt && (
        <>
          {intro(prompt)}
          <textarea ref={area} className="input mono prompt-text" readOnly value={prompt.text} rows={18} aria-label="Prompt" onFocus={(e) => e.currentTarget.select()} />
        </>
      )}
    </Modal>
  );
}
