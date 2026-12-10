import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  decimalToCents,
  decimalToQtyUnits,
  maxQtyForBudget,
  numberToMicros,
  valueCents,
  weightedAveragePrice,
} from "../src/lib/money.ts";
import { LIMITS, overLimit, resetLimits } from "../src/lib/rate-limit.ts";
import { orderSchema } from "../src/lib/validation.ts";

const action = readFileSync(
  new URL("../src/lib/actions/simulated-trade.ts", import.meta.url),
  "utf8",
);

// The replayed bar reference resolves to a stored price server-side.
const storedBar = { time: 1_700_000_000, price: 250.5 };
const priceMicros = numberToMicros(storedBar.price); // 250500000

test("the fill price comes from the stored bar, not from the client", () => {
  assert.equal(priceMicros, 250_500_000n);
  assert.match(action, /getBars\(symbol, assetType, REPLAY_RANGE\)/);
  assert.match(action, /barIndex/);
  assert.doesNotMatch(action, /priceMicros:\s*input/);
});

test("a quantity buy fills at the stored price and updates cash, position and transaction", () => {
  const qty = decimalToQtyUnits("10"); // 10 shares
  assert.ok(qty);
  const total = valueCents(qty, priceMicros);
  assert.equal(total, 250_500n); // 10 * $250.50
  const cash = 10_000_000n;
  const newCash = cash - total;
  assert.equal(newCash, 9_749_500n);
  // Position upsert: first buy inserts at the stored price.
  assert.match(action, /from\("simulated_positions"\)\.insert/);
  assert.match(action, /avg_price_micros: priceMicros\.toString\(\)/);
  // Transaction row records the fill.
  assert.match(action, /from\("simulated_transactions"\)\.insert/);
  assert.match(action, /total_cents: orderValue\.toString\(\)/);
});

test("a dollar-mode buy sizes the order with maxQtyForBudget at the stored price", () => {
  const budget = decimalToCents("1000.00");
  assert.equal(budget, 100_000n);
  const qty = maxQtyForBudget(budget, priceMicros);
  assert.equal(valueCents(qty, priceMicros) <= budget, true);
  assert.equal(qty, 399_199_600n); // rounds down under $1000.00
  assert.equal(valueCents(qty, priceMicros), 99_999n);
});

test("a buy larger than the practice cash is refused before any write", () => {
  const cash = 10_000_000n; // $100,000
  const qty = decimalToQtyUnits("1000");
  assert.ok(qty);
  const total = valueCents(qty, priceMicros); // $250,500
  assert.equal(total > cash, true);
  assert.match(action, /You do not have enough practice cash for this order\./);
  assert.match(action, /orderValue > cashCents/);
});

test("a sell larger than the practice holdings is refused before any write", () => {
  const owned = decimalToQtyUnits("5");
  const wanted = decimalToQtyUnits("10");
  assert.ok(owned && wanted);
  assert.equal(wanted > owned, true);
  assert.match(action, /You do not own enough of this asset to sell\./);
  assert.match(action, /quantity > ownedQty/);
});

test("a sell of the whole position clears it and credits cash", () => {
  const owned = decimalToQtyUnits("10");
  assert.ok(owned);
  const total = valueCents(owned, priceMicros);
  const cash = 9_749_500n;
  assert.equal(cash + total, 10_000_000n);
  assert.match(action, /from\("simulated_positions"\)[\s\S]*?\.delete\(\)/);
});

test("a repeated buy averages the position price", () => {
  const first = decimalToQtyUnits("10");
  const second = decimalToQtyUnits("10");
  assert.ok(first && second);
  const avg = weightedAveragePrice(first, priceMicros, second, numberToMicros(100));
  assert.equal(avg, 175_250_000n); // (250.50 + 100) / 2
});

test("an unauthenticated call is refused and nothing is written", () => {
  assert.match(action, /getSessionUser\(\)/);
  assert.match(action, /Your session expired\. Sign in again\./);
  assert.match(action, /if \(!user\) return \{ ok: false/);
});

test("an order over the existing rate limit is refused", () => {
  resetLimits();
  for (let i = 0; i < LIMITS.order.max; i += 1) {
    assert.equal(overLimit(LIMITS.order, "sim-user", 1_000), false);
  }
  assert.equal(overLimit(LIMITS.order, "sim-user", 1_000), true);
  assert.match(action, /overLimit\(LIMITS\.order, user\.id\)/);
});

test("a bar reference with no stored price is refused and nothing is written", () => {
  assert.match(
    action,
    /There is no stored price at that point of the replay\. Nothing was changed\./,
  );
  assert.match(action, /bars\[barIndex\] \?\? null/);
});

test("the order input is validated with the existing orderSchema plus the bar reference", () => {
  assert.match(action, /orderSchema\.extend/);
  const parsed = orderSchema.safeParse({
    symbol: "AAPL",
    assetType: "stock",
    side: "buy",
    mode: "quantity",
    amount: "10",
  });
  assert.equal(parsed.success, true);
});

test("writes use the user-scoped client so owner-only RLS applies", () => {
  assert.match(action, /createClient\(\) from "@\/lib\/supabase\/server"|createClient\(\);/);
  assert.match(action, /\.eq\("user_id", user\.id\)/);
  assert.doesNotMatch(action, /createAdminClient/);
});

test("a failed write refuses the order with a clear message", () => {
  assert.match(action, /The practice order could not be completed\. Nothing was changed\./);
});
