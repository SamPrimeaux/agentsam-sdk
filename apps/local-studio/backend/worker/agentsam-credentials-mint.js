/**
 * Local Studio Worker binding over the canonical Identity credential
 * authority (@inneranimalmedia/agentsam-identity/core/studio-credentials).
 * All registry semantics (mint, list, rotate, revoke, delegated issuance)
 * live in the packaged Identity system; this module only injects Studio
 * host context — the Studio vault actor identity and the ACP run-lineage
 * check — so behavior here is identical to calling Identity directly.
 */

import { assertAcpRunLineage } from './acp-delegation-policy.js';
import appManifest from '../../agentsam.app.json' with { type: 'json' };
import {
  issueDelegatedCredential as issueCanonical,
  listStudioCredentials as listCanonical,
  mintStudioCredential as mintCanonical,
  renewDelegatedCredential as renewCanonical,
  revokeDelegatedChild as revokeChildCanonical,
  revokeStudioCredential as revokeCanonical,
  rotateStudioCredential as rotateCanonical,
} from '@inneranimalmedia/agentsam-identity/core/studio-credentials';

export {
  DelegationError,
  MAX_ACTIVE_DELEGATED_CHILDREN,
  isMissingDelegationSchema,
  resolveCredentialScopes,
  scopeCovers,
} from '@inneranimalmedia/agentsam-identity/core/studio-credentials';

const STUDIO_VAULT_ACTOR = appManifest.id;

function studioEnv(env) {
  return { ...env, AGENTSAM_VAULT_ACTOR: STUDIO_VAULT_ACTOR, assertRunLineage: assertAcpRunLineage };
}

export function mintStudioCredential(env, input) {
  return mintCanonical(studioEnv(env), input);
}

export function listStudioCredentials(env, accountId) {
  return listCanonical(studioEnv(env), accountId);
}

export function rotateStudioCredential(env, input) {
  return rotateCanonical(studioEnv(env), input);
}

export function revokeStudioCredential(env, input) {
  return revokeCanonical(studioEnv(env), input);
}

export function issueDelegatedCredential(env, input) {
  return issueCanonical(studioEnv(env), input);
}

export function renewDelegatedCredential(env, input) {
  return renewCanonical(studioEnv(env), input);
}

export function revokeDelegatedChild(env, input) {
  return revokeChildCanonical(studioEnv(env), input);
}
