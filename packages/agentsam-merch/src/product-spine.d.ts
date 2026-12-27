/** Pure merchant inventory projections; the commerce host owns persistence and authorization. */
export const PRODUCT_SOURCE_KINDS: readonly ["merchant_managed", "connected_provider"];
export interface MerchantProductSource {
  readonly product_id: number;
  readonly kind: (typeof PRODUCT_SOURCE_KINDS)[number];
  readonly provider: string | null;
  readonly label: string;
  readonly catalog_id: string | number | null;
  readonly external_id: string | number | null;
  readonly sync_status: string | null;
  readonly manages_inventory: boolean;
}
export interface InventoryGroup {
  id: number;
  title: string;
  status: string;
  source: MerchantProductSource;
  variants: { id: number; sku: string; size: string; color: string; inventory_qty: number; price_cents: number | null }[];
  total_available: number;
  low_stock_count: number;
}
export function resolveProductSource(product: {id: number | string}, linkedProvider?: Record<string, unknown> | null): MerchantProductSource;
export function groupProductInventory(rows?: Record<string, unknown>[], links?: Record<string, unknown>[]): InventoryGroup[];
export function validateInventoryAdjustment(requested: unknown, expected?: unknown): Readonly<{quantity: number; expected: number | null}>;
