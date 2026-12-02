import type { CoProProject } from "@inneranimalmedia/copro-project";

export declare class MemoryProjectStore {
  save(project: CoProProject): Promise<CoProProject>;
  load(id: string): Promise<CoProProject | null>;
  loadRecent(): Promise<CoProProject | null>;
  list(): Promise<CoProProject[]>;
  remove(id: string): Promise<boolean>;
}

export declare class FallbackProjectStore {
  constructor(stores: Array<BrowserIndexedDbProjectStore | BrowserLocalStorageProjectStore>);
  save(project: CoProProject): Promise<CoProProject>;
  load(id: string): Promise<CoProProject | null>;
  loadRecent(): Promise<CoProProject | null>;
  list(): Promise<CoProProject[]>;
  remove(id: string): Promise<void>;
}

export declare class BrowserLocalStorageProjectStore {
  constructor(options?: { storage?: Storage; prefix?: string });
  save(project: CoProProject): Promise<CoProProject>;
  load(id: string): Promise<CoProProject | null>;
  loadRecent(): Promise<CoProProject | null>;
  list(): Promise<CoProProject[]>;
  remove(id: string): Promise<void>;
}
export declare class BrowserIndexedDbProjectStore {
  constructor(options?: {
    indexedDB?: IDBFactory;
    databaseName?: string;
    legacyStorage?: Storage | null;
    legacyPrefixes?: string[];
    legacyOwnerId?: string | null;
    legacyOwnerKey?: string;
  });
  open(): Promise<IDBDatabase>;
  save(project: CoProProject): Promise<CoProProject>;
  load(id: string): Promise<CoProProject | null>;
  loadRecent(): Promise<CoProProject | null>;
  list(): Promise<CoProProject[]>;
  remove(id: string): Promise<void>;
}

export declare class RemoteCoProProjectStore {
  constructor(options?: { baseUrl?: string; fetchImpl?: typeof fetch });
  save(project: CoProProject): Promise<CoProProject>;
  load(id: string): Promise<CoProProject | null>;
  loadRecent(): Promise<CoProProject | null>;
  list(): Promise<CoProProject[]>;
  remove(id: string): Promise<void>;
}

export declare class MirrorProjectStore {
  constructor(options: {
    local: Pick<BrowserIndexedDbProjectStore | BrowserLocalStorageProjectStore | FallbackProjectStore, "save" | "load" | "loadRecent" | "list" | "remove">;
    remote: RemoteCoProProjectStore;
    onRemoteError?: ((error: unknown) => void) | null;
    onRemoteSuccess?: (() => void) | null;
  });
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

export type CoProStoredMediaMetadata = Omit<CoProStoredMediaItem, "file"> & {
  file?: File | Blob;
  previewUrl?: string;
};

export declare class RemoteCoProMediaStore {
  constructor(options?: { baseUrl?: string; fetchImpl?: typeof fetch });
  put(item: CoProStoredMediaItem): Promise<CoProStoredMediaItem>;
  get(id: string): Promise<CoProStoredMediaItem | null>;
  list(): Promise<CoProStoredMediaMetadata[]>;
  save(id: string, file: File | Blob): Promise<{id: string;name: string;size: number}>;
  load(id: string): Promise<CoProStoredMedia | null>;
  loadMany(ids: Iterable<string>): Promise<CoProStoredMedia[]>;
  remove(id: string): Promise<void>;
}

export declare class MirrorMediaStore {
  constructor(options: {
    local: Pick<BrowserIndexedDbMediaStore | BrowserOpfsMediaStore | FallbackMediaStore, "put" | "get" | "list" | "save" | "load" | "loadMany" | "remove">;
    remote: RemoteCoProMediaStore;
    onRemoteError?: ((error: unknown) => void) | null;
    onRemoteSuccess?: (() => void) | null;
  });
  put(item: CoProStoredMediaItem): Promise<CoProStoredMediaItem>;
  get(id: string): Promise<CoProStoredMediaItem | null>;
  list(): Promise<CoProStoredMediaMetadata[]>;
  save(id: string, file: File | Blob): Promise<{id: string;name: string;size: number}>;
  load(id: string): Promise<CoProStoredMedia | null>;
  loadMany(ids: Iterable<string>): Promise<CoProStoredMedia[]>;
  remove(id: string): Promise<void>;
}

export declare class BrowserOpfsMediaStore {
  constructor(options?: { storage?: StorageManager; directoryName?: string });
  open(): Promise<FileSystemDirectoryHandle>;
  put(item: CoProStoredMediaItem): Promise<CoProStoredMediaItem>;
  get(id: string): Promise<CoProStoredMediaItem | null>;
  list(): Promise<CoProStoredMediaItem[]>;
  save(id: string, file: File | Blob): Promise<CoProStoredMediaItem>;
  load(id: string): Promise<CoProStoredMedia | null>;
  loadMany(ids: Iterable<string>): Promise<CoProStoredMedia[]>;
  remove(id: string): Promise<void>;
}

export declare class FallbackMediaStore {
  constructor(stores: Array<BrowserIndexedDbMediaStore | BrowserOpfsMediaStore>);
  put(item: CoProStoredMediaItem): Promise<CoProStoredMediaItem>;
  get(id: string): Promise<CoProStoredMediaItem | null>;
  list(): Promise<CoProStoredMediaItem[]>;
  save(id: string, file: File | Blob): Promise<{id: string;name: string;size: number}>;
  load(id: string): Promise<CoProStoredMedia | null>;
  loadMany(ids: Iterable<string>): Promise<CoProStoredMedia[]>;
  remove(id: string): Promise<void>;
}

export declare function createBrowserMediaStore(options?: {
  indexedDB?: IDBFactory;
  storage?: StorageManager;
  databaseName?: string;
  directoryName?: string;
  legacyDatabaseName?: string | null;
  legacyOwnerId?: string | null;
}): FallbackMediaStore;

export declare class BrowserIndexedDbMediaStore {
  constructor(options?: {
    indexedDB?: IDBFactory;
    databaseName?: string;
    name?: string;
    storeName?: string;
    legacyDatabaseName?: string | null;
    legacyOwnerId?: string | null;
  });
  open(): Promise<IDBDatabase>;
  put(item: CoProStoredMediaItem): Promise<CoProStoredMediaItem>;
  get(id: string): Promise<CoProStoredMediaItem | null>;
  list(): Promise<CoProStoredMediaItem[]>;
  save(id: string, file: File | Blob): Promise<{id: string;name: string;size: number}>;
  load(id: string): Promise<CoProStoredMedia | null>;
  loadMany(ids: Iterable<string>): Promise<CoProStoredMedia[]>;
  remove(id: string): Promise<void>;
}
