import { useEffect, useState } from 'react';
import type { CreativeArtifact, CreativeType } from './creative-model';

export type UserTemplate = {
  id: string;
  title: string;
  collection: string;
  artifactType: CreativeType;
  data: CreativeArtifact['data'];
  createdAt: number;
  updatedAt: number;
};

const KEY = 'dcx.templates.v1';
const EVENT = 'dcx-templates-changed';
export const DEFAULT_COLLECTION = 'My templates';
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const newId = () => 'tpl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function read(): UserTemplate[] {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(value) ? value.filter(item => item && typeof item.id === 'string' && typeof item.title === 'string' && item.data) : [];
  } catch { return []; }
}
function write(items: UserTemplate[]): boolean {
  try { localStorage.setItem(KEY, JSON.stringify(items)); window.dispatchEvent(new Event(EVENT)); return true; }
  catch { return false; }
}

export function useUserTemplates(): UserTemplate[] {
  const [items, setItems] = useState<UserTemplate[]>(read);
  useEffect(() => {
    const refresh = () => setItems(read());
    window.addEventListener(EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => { window.removeEventListener(EVENT, refresh); window.removeEventListener('storage', refresh); };
  }, []);
  return items;
}

export function saveArtifactAsTemplate(artifact: CreativeArtifact, collection = DEFAULT_COLLECTION): UserTemplate | null {
  const now = Date.now();
  const template: UserTemplate = { id: newId(), title: artifact.name, collection, artifactType: artifact.type, data: clone(artifact.data), createdAt: now, updatedAt: now };
  return write([template, ...read()]) ? template : null;
}

export async function templateFromFile(file: File, collection = DEFAULT_COLLECTION): Promise<{ template?: UserTemplate; error?: string }> {
  const title = file.name.replace(/\.[^.]+$/, '') || 'Untitled template';
  const text = await file.text();
  const now = Date.now();
  let artifactType: CreativeType; let data: CreativeArtifact['data'];
  if (/\.html?$/i.test(file.name)) {
    artifactType = 'code';
    data = { files: [{ id: 'index-html', name: 'index.html', language: 'html', content: text }], activeFileId: 'index-html', previewOpen: true } as unknown as CreativeArtifact['data'];
  } else if (/\.json$/i.test(file.name)) {
    try {
      const parsed = JSON.parse(text) as { type?: CreativeType; data?: CreativeArtifact['data']; name?: string };
      if (!parsed.type || !parsed.data) return { error: 'This JSON file is not a PrimeTech export.' };
      artifactType = parsed.type; data = parsed.data;
    } catch { return { error: 'This file is not valid JSON.' }; }
  } else return { error: 'Upload an .html file or a PrimeTech .json export.' };
  const template: UserTemplate = { id: newId(), title, collection, artifactType, data, createdAt: now, updatedAt: now };
  return write([template, ...read()]) ? { template } : { error: 'Browser storage is full. Delete a template and try again.' };
}

const update = (id: string, fn: (item: UserTemplate) => UserTemplate) => write(read().map(item => item.id === id ? { ...fn(item), updatedAt: Date.now() } : item));
export const renameTemplate = (id: string, title: string) => { const next = title.trim(); return next ? update(id, item => ({ ...item, title: next })) : false; };
export const moveTemplate = (id: string, collection: string) => { const next = collection.trim(); return next ? update(id, item => ({ ...item, collection: next })) : false; };
export const deleteTemplate = (id: string) => write(read().filter(item => item.id !== id));
export function duplicateTemplate(id: string): boolean {
  const items = read(); const source = items.find(item => item.id === id); if (!source) return false;
  const now = Date.now();
  return write([{ ...clone(source), id: newId(), title: source.title + ' copy', createdAt: now, updatedAt: now }, ...items]);
}
export const collectionsOf = (items: UserTemplate[]) => Array.from(new Set([DEFAULT_COLLECTION, ...items.map(item => item.collection)]));
