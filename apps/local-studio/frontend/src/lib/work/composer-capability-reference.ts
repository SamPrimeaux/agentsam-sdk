import type { ComposerCatalogEntry } from '@inneranimalmedia/agentsam-workbench/capabilities';

/** Stable account-catalog reference, never a grant or a tool invocation. */
export type ComposerCapabilityReference = {
  id: string;
  kind: 'plugin' | 'mcp' | 'connection' | 'skill' | 'agent';
  label: string;
  mention: string;
};

export function capabilityReference(entry: ComposerCatalogEntry): ComposerCapabilityReference | null {
  if (!entry.ready || entry.action.type !== 'mention' ||
      !['plugin','mcp','connection','skill','agent'].includes(entry.kind)) return null;
  return { id: entry.id, kind: entry.kind as ComposerCapabilityReference['kind'], label: entry.label, mention: entry.mention };
}

export const MAX_COMPOSER_CAPABILITIES = 20;

export function addCapabilityReference(
  current: readonly ComposerCapabilityReference[], next: ComposerCapabilityReference,
): ComposerCapabilityReference[] {
  return current.some(item => item.id === next.id) ? [...current] : current.length >= MAX_COMPOSER_CAPABILITIES ? [...current] : [...current, next];
}

export function validCapabilityReferences(value: unknown): ComposerCapabilityReference[] {
  if (!Array.isArray(value)) return [];
  const result = new Map<string, ComposerCapabilityReference>();
  for (const item of value) {
    if (!item || typeof item.id !== 'string' || item.id.length > 260 || !item.id.includes(':') ||
      !['plugin','mcp','connection','skill','agent'].includes(item.kind) ||
      typeof item.label !== 'string' || !item.label.trim() || typeof item.mention !== 'string' || !item.mention.startsWith('@') ||
      !item.id.startsWith((item.kind === 'mcp' ? 'plugin' : item.kind)+':') || item.id.endsWith(':')) continue;
    result.set(item.id, {id:item.id, kind:item.kind, label:item.label.slice(0,120), mention:item.mention.slice(0,120)});
    if (result.size >= MAX_COMPOSER_CAPABILITIES) break;
  }
  return [...result.values()];
}
