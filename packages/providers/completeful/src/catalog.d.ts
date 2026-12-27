export function normalizeCompletefulShops(data: unknown): Record<string, unknown>[];
export function normalizeCompletefulCatalogPage(data: unknown): {
  items: Record<string, unknown>[];
  nextCursor: string | null;
  hasMore: boolean;
};
export function normalizeCompletefulCatalogDetail(data: unknown, fallbackId?: string | null): {
  product: Record<string, unknown>;
  productIds: {completeful_product_id: string | null; catalog_product_id: string | null};
  variants: Record<string, unknown>[] | null;
  printLocations: Record<string, unknown>[] | null;
  images: Record<string, unknown>[] | null;
  mockups: Record<string, unknown>[] | null;
} | null;
