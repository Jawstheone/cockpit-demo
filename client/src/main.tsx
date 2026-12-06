import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { useLang } from './i18n';
import './styles.css';

/** Changer de langue remonte l'application : chaque composant relit ses textes (voir i18n.ts). */
function Root() {
  const lang = useLang();
  return <App key={lang} />;
}

function render() {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  );
}

// Demo : la premiere requete obtient le cookie de session. Sans elle, les appels paralleles du
// demarrage (statut, catalogue, flux SSE) ouvriraient chacun une session differente.
fetch('/api/status', { credentials: 'same-origin' })
  .catch(() => undefined)
  .finally(render);
