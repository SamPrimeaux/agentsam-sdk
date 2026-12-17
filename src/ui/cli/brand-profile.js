import { AGENTSAM_MARK } from '../brand/agentsam-mark.generated.js';
import { PRIMETECH_MARK } from '../brand/primetech-mark.generated.js';
import { PALETTE } from '../theme.js';

export const CLI_BRAND_PROFILES = Object.freeze({
  agentsam: Object.freeze({
    id: 'agentsam',
    name: 'AgentSam',
    prompt: 'Ask AgentSam to do anything',
    accent: PALETTE.teal300,
    mark: AGENTSAM_MARK,
    compactWidth: 26,
    markSource: 'packages/agentsam-brand/assets/iconography/v1/sources/agentsam-mark.svg',
  }),
  primetech: Object.freeze({
    id: 'primetech',
    name: 'PrimeTech',
    prompt: 'Ask PrimeTech to design or build anything',
    accent: PALETTE.purple300,
    mark: PRIMETECH_MARK,
    compactWidth: 18,
    markSource: 'packages/agentsam-brand/assets/iconography/families/primetech/v1/source/core-mono-bare-p-master.svg',
  }),
  inneranimalmedia: Object.freeze({
    id: 'inneranimalmedia',
    name: 'InnerAnimalMedia',
    prompt: 'Ask InnerAnimalMedia to do anything',
    accent: PALETTE.amber300,
    mark: null,
    markSource: null,
  }),
});

export function resolveCliBrandProfile(input = null) {
  const override = input && typeof input === 'object' ? input : {};
  const requested = typeof input === 'string'
    ? input
    : override.id || process.env.AGENTSAM_CLI_BRAND || 'agentsam';
  const id = String(requested).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const base = CLI_BRAND_PROFILES[id] || CLI_BRAND_PROFILES.agentsam;
  return Object.freeze({ ...base, ...override, id: base.id });
}
