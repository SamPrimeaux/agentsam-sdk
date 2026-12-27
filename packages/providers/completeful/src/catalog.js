// Normalize external Completeful response envelopes without CMS persistence or account state.
export function normalizeCompletefulShops(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.shops)) return data.shops;
  if (Array.isArray(data?.items)) return data.items;
  return [];
}

export function normalizeCompletefulCatalogPage(data) {
  const items = Array.isArray(data?.items)
    ? data.items
    : Array.isArray(data?.products)
      ? data.products
      : [];

  const pagination = data?.pagination || {};
  return {
    items,
    nextCursor: pagination.next_cursor ?? data?.next_cursor ?? null,
    hasMore: pagination.has_more ?? data?.has_more ?? Boolean(pagination.next_cursor ?? data?.next_cursor),
  };
}

/** Read supplier detail and resolve its identity aliases, leaving persistence to the host. */
export function normalizeCompletefulCatalogDetail(data, fallbackId = null) {
  const product = data?.product || data?.item || data?.data?.product || data;
  if (!product || typeof product !== "object" || Array.isArray(product)) return null;
  const map = (items, fn) => Array.isArray(items) ? items.map(fn) : null;
  return {
    product,
    productIds: {
      completeful_product_id: product.completeful_product_id || product.catalog_product_id || product.id || fallbackId,
      catalog_product_id: product.catalog_product_id || product.completeful_product_id || product.id || fallbackId,
    },
    variants: map(product.variants, (v) => ({
      ...v,
      completeful_variant_id: v.completeful_variant_id || v.catalog_variant_id || v.id,
      catalog_variant_id: v.catalog_variant_id || v.completeful_variant_id || v.id,
    })),
    printLocations: map(product.print_locations, (l) => ({ ...l, print_location_id: l.print_location_id || l.id })),
    images: map(product.images, (img) => img),
    mockups: map(product.mockups, (m) => ({ ...m, mockup_id: m.mockup_id || m.id })),
  };
}
