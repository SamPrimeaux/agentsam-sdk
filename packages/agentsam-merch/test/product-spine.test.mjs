import { test } from "node:test";
import assert from "node:assert/strict";
import { PRODUCT_SOURCE_KINDS, resolveProductSource, groupProductInventory, validateInventoryAdjustment } from "../src/index.js";
import * as spine from "@inneranimalmedia/agentsam-merch/product-spine";

test("main and subpath expose the same merchant inventory kernel", () => {
  assert.equal(spine.resolveProductSource, resolveProductSource);
  assert.deepEqual(PRODUCT_SOURCE_KINDS, ["merchant_managed", "connected_provider"]);
  assert.equal(resolveProductSource({id: 1}).kind, "merchant_managed");
  assert.equal(resolveProductSource({id: 1}, {completeful_catalog_product_id: "cat_1"}).provider, "completeful");
  assert.equal(resolveProductSource({id: 1}, {provider: " Printify ", external_id: "prod"}).provider, "printify");
  assert.equal(resolveProductSource({id: 1}, {provider: "local", external_id: "local"}).kind, "merchant_managed");
  assert.throws(() => resolveProductSource({id: 0}), /Valid merchant product id required/);
});

test("inventory grouping keeps merchant variant identity and connected supplier metadata", () => {
  const rows = [
    {id: 7, product_id: 1, product_title: "A", sku: "a", size: "S", inventory_qty: 2},
    {id: 8, product_id: 1, product_title: "A", sku: "b", size: "M", inventory_qty: 20},
    {id: 8, product_id: 1, product_title: "A", sku: "duplicate", inventory_qty: 100},
    {id: 9, product_id: 2, product_title: "B", sku: "c", inventory_qty: 6},
  ];
  const groups = groupProductInventory(rows, [{product_id: 1, completeful_store_product_id: "external"}]);
  assert.equal(groups[0].id, 1);
  assert.equal(groups[0].total_available, 22);
  assert.equal(groups[0].low_stock_count, 1);
  assert.equal(groups[0].source.external_id, "external");
  assert.equal(groups[0].variants.length, 2);
  assert.equal(groups[1].source.kind, "merchant_managed");
});

test("quantity adjustment preserves compare-and-set expectations and rejects invalid values", () => {
  assert.deepEqual(validateInventoryAdjustment("3", 2), {quantity: 3, expected: 2});
  for (const value of [null, "", -1, NaN, 0.5, 100000001]) assert.throws(() => validateInventoryAdjustment(value), RangeError);
  assert.throws(() => validateInventoryAdjustment(1, -1), RangeError);
});
