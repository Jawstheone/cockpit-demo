import { snykApi } from '../api';
import { PromptDialog as GenericPromptDialog } from '../components/PromptDialog';
import { tr } from '../i18n';
import { formatNumber } from './format';

/** Prompt de remediation du repo, autonome, a copier ou telecharger pour Claude Code. */
export function PromptDialog({ repo, onClose }: { repo: string; onClose: () => void }) {
  return (
    <GenericPromptDialog
      title={tr('Prompt de remédiation pour Claude Code', 'Claude Code remediation prompt')}
      loadKey={repo}
      load={() => snykApi.prompt(repo)}
      onClose={onClose}
      intro={(prompt) => (
        <>
          <p className="small" style={{ margin: 0 }}>
            <strong>{prompt.repo}</strong> · {tr('pôle', 'team')} {prompt.orgName} ·{' '}
            {prompt.projects > 1 ? tr(`${prompt.projects} sous-projets`, `${prompt.projects} sub-projects`) : tr(`${prompt.projects} sous-projet`, `${prompt.projects} sub-project`)} ·{' '}
            {prompt.open > 1 ? tr(`${formatNumber(prompt.open)} ouvertes`, `${formatNumber(prompt.open)} open`) : tr(`${formatNumber(prompt.open)} ouverte`, `${formatNumber(prompt.open)} open`)} ·{' '}
            {prompt.masked > 1 ? tr(`${formatNumber(prompt.masked)} masquées`, `${formatNumber(prompt.masked)} hidden`) : tr(`${formatNumber(prompt.masked)} masquée`, `${formatNumber(prompt.masked)} hidden`)}
            {prompt.truncated
              ? tr(
                  ` · ${formatNumber(prompt.truncated)} moins prioritaires non listées (le prompt donne la route pour les lire)`,
                  ` · ${formatNumber(prompt.truncated)} lower-priority issues not listed (the prompt gives the route to read them)`,
                )
              : ''}
          </p>
          <p className="muted small" style={{ margin: 0 }}>
            {tr(
              'À coller dans Claude Code, ouvert à la racine de ce repo. Le prompt embarque les issues de la dernière collecte : il fonctionne sans Cockpit, et relit l’état à jour si Cockpit répond. Claude présente son analyse et son plan, puis attend ta validation avant de modifier quoi que ce soit.',
              'Paste into Claude Code, opened at the root of this repo. The prompt embeds the issues from the last collection: it works without Cockpit, and reads the current state again if Cockpit responds. Claude presents its analysis and plan, then waits for your approval before changing anything.',
            )}
          </p>
        </>
      )}
    />
  );
}
