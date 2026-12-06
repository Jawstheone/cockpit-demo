import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

function render() {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

// Demo : la premiere requete obtient le cookie de session. Sans elle, les appels paralleles du
// demarrage (statut, catalogue, flux SSE) ouvriraient chacun une session differente.
fetch('/api/status', { credentials: 'same-origin' })
  .catch(() => undefined)
  .finally(render);
