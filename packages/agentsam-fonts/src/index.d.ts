export type FontCategory = 'sans-serif' | 'serif' | 'display' | 'monospace' | 'handwriting' | 'custom';
export type FontStyle = 'normal' | 'italic' | 'oblique';
export type FontAxisValue = number | [number, number];

export interface FontVariant {
  subset?: string;
  weight: string | number;
  range?: string;
  style?: FontStyle;
  url?: string;
  bytes?: number;
  sha256?: string;
  axes?: Record<string, FontAxisValue>;
}

export interface FontSummary {
  id: string;
  slug: string;
  family: string;
  category: FontCategory;
  source: 'fontsource' | 'upload' | 'external';
  variable: boolean;
  license: string | null;
  weights: Array<string | number>;
  styles: FontStyle[];
  subsets: string[];
  defaultSubset: string;
  variantCount: number;
  previewCssUrl: string;
  accountOwned: boolean;
  updatedAt: string | null;
}

export interface FontDetail extends FontSummary {
  variants: Array<FontVariant & { url: string }>;
}

export interface FontCatalogPage {
  ok: true;
  schema: 'agentsam.font-catalog.v1';
  items: FontSummary[];
  page: { limit: number; nextCursor: string | null; hasMore: boolean };
}

export interface FontCatalogOptions {
  baseUrl?: string;
  apiPath?: string;
  fetchImpl?: typeof fetch;
  credentials?: RequestCredentials;
}

export interface FontListOptions {
  q?: string;
  category?: FontCategory;
  cursor?: string;
  limit?: number;
}

export interface FontObjectListOptions {
  bucket_id?: string;
  prefix?: string;
  cursor?: string;
  limit?: number;
}

export interface FontUploadMetadata {
  family: string;
  slug?: string;
  bucket_id?: string;
  category?: FontCategory;
  weight?: string | number;
  style?: FontStyle;
  subset?: string;
  variable?: boolean;
  range?: string;
  license?: string;
}

export interface LoadFontOptions extends FontCatalogOptions {
  subset?: string;
  family?: string;
  weight?: string | number;
  style?: FontStyle;
  documentRef?: Document;
}

export class FontCatalogError extends Error {
  status: number;
  code: string;
  payload: unknown;
  constructor(message: string, options?: { status?: number; code?: string; payload?: unknown });
}

export interface FontCatalogClient {
  list(params?: FontListOptions): Promise<FontCatalogPage>;
  get(slug: string): Promise<{ ok: true; font: FontDetail }>;
  create(input: { family: string; slug?: string; category?: FontCategory; license?: string; bucket_id?: string; variants: FontVariant[] }): Promise<{ ok: true; font: FontDetail }>;
  sync(): Promise<{ ok: true; source: 'r2-manifest'; manifestUpdatedAt: string | null; families: number; variants: number; variableFamilies: number }>;
  update(slug: string, input: Partial<{ family: string; category: FontCategory; license: string; is_active: boolean; bucket_id: string; variants: FontVariant[] }>): Promise<{ ok: true; font: FontDetail }>;
  remove(slug: string, options?: { purge?: boolean }): Promise<{ ok: true; deleted: boolean; objectsRetained: boolean }>;
  upload(file: File | Blob, metadata: FontUploadMetadata): Promise<{ ok: true; font: FontDetail }>;
  objects(params?: FontObjectListOptions): Promise<{ ok: true; bucketId: string; prefix: string; items: Array<{ key: string; size: number; uploadedAt: string | null; etag: string | null; contentType: string | null }>; page: { truncated: boolean; cursor: string | null } }>;
  cssUrl(slug: string, options?: { subset?: string }): string;
  fileUrl(slug: string, index: number): string;
}

export function createFontCatalogClient(options?: FontCatalogOptions): FontCatalogClient;
export function loadFont(slug: string, options?: LoadFontOptions): Promise<HTMLStyleElement>;
export function fontStackForCategory(family: string, category?: FontCategory): string;
