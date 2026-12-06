/** Aiguillage : vrai Azure DevOps, ou mock si MOCK=1. */
import { config } from './config.js';

const impl = config.mock ? await import('./mock.js') : await import('./azure.js');

export const {
  GUARD_NO_APPROVALS,
  listReleaseDefinitions,
  getReleaseDefinition,
  listReleases,
  getRelease,
  deployStage,
  listPendingApprovals,
  findStage,
  normalizeStageName,
  releaseVersion,
  releaseWebUrl,
  GUARD_LIBRARY,
  listVariableGroups,
  getVariableGroup,
  addVariableGroup,
  updateVariableGroup,
  deleteVariableGroup,
  updateReleaseDefinition,
  createRelease,
} = impl;
