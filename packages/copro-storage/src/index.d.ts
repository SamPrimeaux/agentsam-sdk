import type { CoProProject } from "@inneranimalmedia/copro-project";

export declare class MemoryProjectStore {
  save(project: CoProProject): Promise<CoProProject>;
  load(id: string): Promise<CoProProject | null>;
  loadRecent(): Promise<CoProProject | null>;
  list(): Promise<CoProProject[]>;
  remove(id: string): Promise<boolean>;
}

export declare class BrowserLocalStorageProjectStore {
  constructor(options?: { storage?: Storage; prefix?: string });
  save(project: CoProProject): Promise<CoProProject>;
  load(id: string): Promise<CoProProject | null>;
  loadRecent(): Promise<CoProProject | null>;
  list(): Promise<CoProProject[]>;
  remove(id: string): Promise<void>;
}
export type CoProStoredMedia = {
  id: string;
  file: File | Blob;
  name: string;
  type: string;
  size: number;
  lastModified: number;
};
export type CoProStoredMediaItem = {
  id: string;
  name: string;
  kind: "video" | "image" | "audio" | "scene";
  file: File | Blob;
  durationUs?: number;
  waveform?: number[];
  thumbnails?: string[];
  width?:number;
  height?:number;
  savedAt?: string;
  lastModified?: number;
};

export declare class BrowserIndexedDbMediaStore {
  constructor(options?: { indexedDB?: IDBFactory; databaseName?: string; name?: string; storeName?: string });
  open(): Promise<IDBDatabase>;
  put(item: CoProStoredMediaItem): Promise<CoProStoredMediaItem>;
  get(id: string): Promise<CoProStoredMediaItem | null>;
  list(): Promise<CoProStoredMediaItem[]>;
  save(id: string, file: File | Blob): Promise<{id: string;name: string;size: number}>;
  load(id: string): Promise<CoProStoredMedia | null>;
  loadMany(ids: Iterable<string>): Promise<CoProStoredMedia[]>;
  remove(id: string): Promise<void>;
}
