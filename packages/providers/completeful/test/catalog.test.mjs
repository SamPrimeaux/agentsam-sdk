import test from "node:test";
import assert from "node:assert/strict";
import { normalizeCompletefulCatalogPage, normalizeCompletefulShops, normalizeCompletefulCatalogDetail } from "../src/index.js";

test("provider normalizes supported shop envelopes without copying domain state", () => {
  const shops = [{id:"shop-1"}];
  for (const data of [shops, {shops}, {items:shops}]) assert.equal(normalizeCompletefulShops(data), shops);
  assert.deepEqual(normalizeCompletefulShops(null), []);
});

test("provider normalizes catalog page cursors and explicit completion", () => {
  const items = [{id:"sku-1"}];
  assert.deepEqual(normalizeCompletefulCatalogPage({products:items,next_cursor:"n"}), {items,nextCursor:"n",hasMore:true});
  assert.deepEqual(normalizeCompletefulCatalogPage({items,pagination:{next_cursor:"n",has_more:false}}), {items,nextCursor:"n",hasMore:false});
  assert.deepEqual(normalizeCompletefulCatalogPage(null), {items:[],nextCursor:null,hasMore:false});
});

test("normalize supplier product identity and distinguish absent child collections from empty ones", () => {
  const product = {
    catalog_product_id:"catalog-1",
    variants:[{catalog_variant_id:"variant-1"}],
    print_locations:[{id:"front"}],
    mockups:[],
  };
  const detail = normalizeCompletefulCatalogDetail({data:{product}});
  assert.equal(detail.product, product);
  assert.equal(detail.productIds.completeful_product_id, "catalog-1");
  assert.equal(detail.variants[0].completeful_variant_id, "variant-1");
  assert.equal(detail.printLocations[0].print_location_id, "front");
  assert.deepEqual(detail.mockups, []);
  assert.equal(detail.images, null);
  assert.equal(normalizeCompletefulCatalogDetail(null), null);
  assert.equal(product.variants[0].completeful_variant_id, undefined);
});
