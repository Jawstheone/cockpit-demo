import { snykApi } from '../api';
import { PromptDialog as GenericPromptDialog } from '../components/PromptDialog';
import { formatNumber } from './format';

/** Prompt de remediation du repo, autonome, a copier ou telecharger pour Claude Code. */
export function PromptDialog({ repo, onClose }: { repo: string; onClose: () => void }) {
  return (
    <GenericPromptDialog
      title="Prompt de remédiation pour Claude Code"
      loadKey={repo}
      load={() => snykApi.prompt(repo)}
      onClose={onClose}
      intro={(prompt) => (
        <>
          <p className="small" style={{ margin: 0 }}>
            <strong>{prompt.repo}</strong> · pôle {prompt.orgName} · {prompt.projects} sous-projet{prompt.projects > 1 ? 's' : ''} · {formatNumber(prompt.open)} ouverte
            {prompt.open > 1 ? 's' : ''} · {formatNumber(prompt.masked)} masquée{prompt.masked > 1 ? 's' : ''}
            {prompt.truncated ? ` · ${formatNumber(prompt.truncated)} moins prioritaires non listées (le prompt donne la route pour les lire)` : ''}
          </p>
          <p className="muted small" style={{ margin: 0 }}>
            À coller dans Claude Code, ouvert à la racine de ce repo. Le prompt embarque les issues de la dernière collecte : il fonctionne sans Cockpit, et relit l’état à jour si
            Cockpit répond. Claude présente son analyse et son plan, puis attend ta validation avant de modifier quoi que ce soit.
          </p>
        </>
      )}
    />
  );
}
