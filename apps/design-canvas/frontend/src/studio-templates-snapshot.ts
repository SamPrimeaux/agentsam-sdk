import snapshot from './templates.generated.json';
import type { TemplateBrowserItem } from './components/TemplateBrowserDialog';

type Snapshot = {
  items: Array<{ id: string; kind: string; category: string | null; title: string; description: string; specs: Record<string, unknown>; renderer: string | null; sortOrder: number; payloadKey: string | null; previewKey: string | null }>;
  payloads: Record<string, unknown>;
  previews: Record<string, string>;
};

const urls = new Map<string, string>();
/** Registry rows bundled with the app; payloads become blob URLs so the normal apply path works offline. */
export function snapshotTemplates(): TemplateBrowserItem[] {
  const data = snapshot as unknown as Snapshot;
  return data.items.map((item) => {
    let payloadUrl: string | null = null;
    if (item.payloadKey && item.payloadKey in data.payloads) {
      payloadUrl = urls.get(item.payloadKey) || null;
      if (!payloadUrl) {
        payloadUrl = URL.createObjectURL(new Blob([JSON.stringify(data.payloads[item.payloadKey])], { type: 'application/json' }));
        urls.set(item.payloadKey, payloadUrl);
      }
    }
    return {
      id: item.id, kind: item.kind, title: item.title, description: item.description, category: item.category || undefined,
      specs: item.specs, renderer: item.renderer, sortOrder: item.sortOrder, payloadUrl,
      previewUrl: item.previewKey ? data.previews[item.previewKey] : null,
    };
  });
}
