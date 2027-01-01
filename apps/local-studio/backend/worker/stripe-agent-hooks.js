// Stripe agentic commerce hooks: Stripe asks during an agent checkout and waits for the answer.
// Answers come from the receiving account's own catalog. Nothing from the request is stored here.
export const STRIPE_PRICE_AVAILABILITY_HOOK = "delegated_commerce.product_price_availability";
export const STRIPE_ORDER_APPROVAL_HOOK = "v1.delegated_checkout.finalize_checkout";
export const isStripeAgentHook = type => type === STRIPE_PRICE_AVAILABILITY_HOOK || type === STRIPE_ORDER_APPROVAL_HOOK;

const text = value => (typeof value === "string" ? value.trim() : "");
const validSku = value => value.length > 0 && value.length <= 200;

// A SKU is answered only when it belongs to a site owned by this account.
async function findVariant(db, accountId, sku) {
  return db.prepare(
    `SELECT v.inventory_qty, COALESCE(v.price_cents, p.price_cents) AS price_cents, p.status, s.settings_json
       FROM product_variants v
       JOIN products p ON p.id = v.product_id
       JOIN cms_sites s ON s.id = p.site_id AND s.account_id = ?
      WHERE v.sku = ?`,
  ).bind(accountId, sku).first();
}

// Same default as the store checkout; a site can set settings_json.currency.
function siteCurrency(settings) {
  try {
    const currency = text(JSON.parse(settings || "{}").currency).toLowerCase();
    if (/^[a-z]{3}$/.test(currency)) return currency;
  } catch { /* fall through to the default */ }
  return "usd";
}

async function priceAvailability(db, accountId, payload) {
  const sku = text(payload.data?.sku_id);
  const merchant = text(payload.context);
  if (!validSku(sku) || !merchant) return { status: 400, body: { ok: false, error: "stripe_hook_request_invalid" } };
  const row = await findVariant(db, accountId, sku);
  const base = { sku_id: sku, merchant_id: merchant };
  if (!row || row.status !== "active") return { status: 200, body: { ...base, deleted: true } };
  const quantity = Math.max(0, Number(row.inventory_qty) || 0);
  const amount = Number(row.price_cents);
  const priced = Number.isInteger(amount) && amount > 0;
  return {
    status: 200,
    body: {
      ...base,
      availability: { status: quantity > 0 && priced ? "in_stock" : "out_of_stock", quantity },
      ...(priced ? { price: { unit_amount: amount, currency: siteCurrency(row.settings_json) } } : {}),
      as_of: Math.floor(Date.now() / 1000),
    },
  };
}

const decline = reason => ({ status: 200, body: { manual_approval_details: { type: "declined", declined: { reason } } } });

// Approves only when every line is an active product of this account with enough stock.
async function orderApproval(db, accountId, payload) {
  const lines = payload.data?.line_item_details;
  if (!Array.isArray(lines) || !lines.length || lines.length > 100) return decline("The order has no items that can be checked.");
  const wanted = new Map();
  for (const line of lines) {
    const sku = text(line?.sku_id);
    const quantity = Number(line?.quantity);
    if (!validSku(sku) || !Number.isInteger(quantity) || quantity < 1) return decline("An item in the order is not valid.");
    wanted.set(sku, (wanted.get(sku) || 0) + quantity);
  }
  for (const [sku, quantity] of wanted) {
    const row = await findVariant(db, accountId, sku);
    if (!row || row.status !== "active") return decline("An item is no longer for sale.");
    if (quantity > (Number(row.inventory_qty) || 0)) return decline("There is not enough stock for an item.");
  }
  return { status: 200, body: { manual_approval_details: { type: "approved" } } };
}

/** Reads only, so a retried request is safe to answer again. */
export async function answerStripeAgentHook(db, accountId, payload) {
  if (payload.type === STRIPE_PRICE_AVAILABILITY_HOOK) return priceAvailability(db, accountId, payload);
  return orderApproval(db, accountId, payload);
}
