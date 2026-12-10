"use server";

import { getBars } from "@/lib/market-data/alpaca";
import {
  decimalToCents,
  decimalToQtyUnits,
  maxQtyForBudget,
  numberToMicros,
  valueCents,
  weightedAveragePrice,
} from "@/lib/money";
import { LIMITS, overLimit } from "@/lib/rate-limit";
import { normalizeSymbol } from "@/lib/symbols";
import { createClient } from "@/lib/supabase/server";
import { getSessionUser } from "@/lib/supabase/session";
import { orderSchema } from "@/lib/validation";
import { z } from "zod";

/**
 * Simulated (practice) orders fill at the stored price of a replayed bar.
 * The price is always resolved server-side from the same stored-bar source
 * the practice page uses (getBars); a client-sent price is never trusted.
 * No simulated-book RPC exists, so the writes go through the user-scoped
 * Supabase client and any failed write refuses the order with nothing changed.
 */

const simulatedOrderSchema = orderSchema.extend({
  barIndex: z.number().int().min(0).max(100_000),
});

export type SimulatedOrderResult =
  | { ok: true; message: string }
  | { ok: false; message: string };

const REPLAY_RANGE = "1M";

export async function placeSimulatedOrder(input: unknown): Promise<SimulatedOrderResult> {
  const parsed = simulatedOrderSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: "Check the order and try again." };
  }

  const user = await getSessionUser();
  if (!user) return { ok: false, message: "Your session expired. Sign in again." };
  if (overLimit(LIMITS.order, user.id)) {
    return { ok: false, message: "Too many orders in a row. Wait a minute and try again." };
  }

  const symbol = normalizeSymbol(parsed.data.symbol);
  if (!symbol) return { ok: false, message: "That symbol is not supported." };

  const { assetType, side, mode, amount, barIndex } = parsed.data;

  // Resolve the fill price from the stored bars, never from the client.
  let bars;
  try {
    bars = await getBars(symbol, assetType, REPLAY_RANGE);
  } catch {
    return { ok: false, message: "Stored prices are temporarily unavailable. Nothing was changed." };
  }
  const bar = bars[barIndex] ?? null;
  if (!bar || !(bar.value > 0)) {
    return { ok: false, message: "There is no stored price at that point of the replay. Nothing was changed." };
  }

  let priceMicros;
  try {
    priceMicros = numberToMicros(bar.value);
  } catch {
    return { ok: false, message: "There is no stored price at that point of the replay. Nothing was changed." };
  }

  const supabase = await createClient();

  const { data: accountRow, error: accountError } = await supabase
    .from("simulated_accounts")
    .select("cash_cents")
    .eq("user_id", user.id)
    .maybeSingle();
  if (accountError || !accountRow) {
    return {
      ok: false,
      message: "Your practice account is missing. Apply the simulated-book migration, then sign in again.",
    };
  }
  const cashCents = BigInt(String(accountRow.cash_cents));

  const { data: positionRow } = await supabase
    .from("simulated_positions")
    .select("quantity_units, avg_price_micros, asset_name")
    .eq("user_id", user.id)
    .eq("symbol", symbol)
    .maybeSingle();

  const ownedQty = positionRow ? BigInt(String(positionRow.quantity_units)) : 0n;
  const ownedAvg = positionRow ? BigInt(String(positionRow.avg_price_micros)) : 0n;
  const assetName =
    (positionRow?.asset_name as string | undefined) || symbol;

  let quantity = 0n;
  if (mode === "quantity") {
    const parsedQty = decimalToQtyUnits(amount);
    if (!parsedQty) return { ok: false, message: "Enter a valid quantity." };
    quantity = parsedQty;
  } else {
    const notional = decimalToCents(amount);
    if (!notional) return { ok: false, message: "Enter a valid dollar amount." };
    if (side === "buy" && notional > cashCents) {
      return { ok: false, message: "You do not have enough practice cash for this order." };
    }
    if (side === "sell") {
      const positionValue = ownedQty > 0n ? valueCents(ownedQty, priceMicros) : 0n;
      if (notional > positionValue) {
        return { ok: false, message: "You do not own enough of this asset to sell." };
      }
    }
    quantity = maxQtyForBudget(notional, priceMicros);
  }

  if (quantity <= 0n) return { ok: false, message: "That order is too small at the stored price." };

  const orderValue = valueCents(quantity, priceMicros);
  if (orderValue <= 0n) return { ok: false, message: "That order is too small at the stored price." };

  // Money and holdings bounds before any write.
  if (side === "buy" && orderValue > cashCents) {
    return { ok: false, message: "You do not have enough practice cash for this order." };
  }
  if (side === "sell" && quantity > ownedQty) {
    return { ok: false, message: "You do not own enough of this asset to sell." };
  }

  // No simulated-book RPC exists: write the book with the user-scoped client
  // so owner-only RLS applies, and refuse when any write fails.
  const newCash = side === "buy" ? cashCents - orderValue : cashCents + orderValue;

  const { error: cashError } = await supabase
    .from("simulated_accounts")
    .update({ cash_cents: newCash.toString(), updated_at: new Date().toISOString() })
    .eq("user_id", user.id);
  if (cashError) {
    return { ok: false, message: "The practice order could not be completed. Nothing was changed." };
  }

  if (side === "buy") {
    if (ownedQty <= 0n) {
      const { error } = await supabase.from("simulated_positions").insert({
        user_id: user.id,
        symbol,
        asset_type: assetType,
        asset_name: assetName,
        quantity_units: quantity.toString(),
        avg_price_micros: priceMicros.toString(),
      });
      if (error) {
        return { ok: false, message: "The practice order could not be completed. Nothing was changed." };
      }
    } else {
      const newQty = ownedQty + quantity;
      const newAvg = weightedAveragePrice(ownedQty, ownedAvg, quantity, priceMicros);
      const { error } = await supabase
        .from("simulated_positions")
        .update({
          quantity_units: newQty.toString(),
          avg_price_micros: newAvg.toString(),
          asset_type: assetType,
          updated_at: new Date().toISOString(),
        })
        .eq("user_id", user.id)
        .eq("symbol", symbol);
      if (error) {
        return { ok: false, message: "The practice order could not be completed. Nothing was changed." };
      }
    }
  } else {
    const remaining = ownedQty - quantity;
    if (remaining <= 0n) {
      const { error } = await supabase
        .from("simulated_positions")
        .delete()
        .eq("user_id", user.id)
        .eq("symbol", symbol);
      if (error) {
        return { ok: false, message: "The practice order could not be completed. Nothing was changed." };
      }
    } else {
      const { error } = await supabase
        .from("simulated_positions")
        .update({ quantity_units: remaining.toString(), updated_at: new Date().toISOString() })
        .eq("user_id", user.id)
        .eq("symbol", symbol);
      if (error) {
        return { ok: false, message: "The practice order could not be completed. Nothing was changed." };
      }
    }
  }

  const { error: txError } = await supabase.from("simulated_transactions").insert({
    user_id: user.id,
    symbol,
    side,
    quantity_units: quantity.toString(),
    price_micros: priceMicros.toString(),
    total_cents: orderValue.toString(),
  });
  if (txError) {
    return { ok: false, message: "The practice order could not be recorded. Nothing was changed." };
  }

  const verb = side === "buy" ? "Bought" : "Sold";
  return { ok: true, message: `${verb} ${symbol} at the stored replay price.` };
}
