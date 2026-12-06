import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { useLang } from './i18n';
import { setDemoLinks } from './safeUrl';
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
// Le statut dit aussi si on est en demo : les liens vers des outils a compte sont alors retires.
fetch('/api/status', { credentials: 'same-origin' })
  .then((res) => res.json())
  .then((status) => setDemoLinks(status?.demo === true))
  .catch(() => undefined)
  .finally(render);
