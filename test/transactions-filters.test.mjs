import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const page = readFileSync(
  new URL("../src/app/(platform)/transactions/page.tsx", import.meta.url),
  "utf8",
);
const table = readFileSync(
  new URL("../src/components/transactions/transactions-table.tsx", import.meta.url),
  "utf8",
);
const portfolio = readFileSync(new URL("../src/lib/portfolio.ts", import.meta.url), "utf8");

test("the page reads side, type, and symbol from the URL and passes them to getTransactions", () => {
  assert.match(page, /searchParams[^}]*side\?: string; type\?: string; symbol\?: string/);
  assert.match(page, /side: params\.side/);
  assert.match(page, /assetType: params\.type/);
  assert.match(page, /symbol,/);
});

test("the page renders filter chips for buys, sells, stocks, and crypto", () => {
  assert.match(page, /side=buy/);
  assert.match(page, /side=sell/);
  assert.match(page, /type=stock/);
  assert.match(page, /type=crypto/);
});

test("the page offers a symbol text box", () => {
  assert.match(page, /name="symbol"/);
  assert.match(page, /aria-label="Filter by symbol"/);
});

test("the empty state offers a way back to the unfiltered list", () => {
  assert.match(table, /No transactions match these filters\./);
  assert.match(table, /href="\/transactions"/);
  assert.match(table, /Clear filters/);
});

test("getTransactions applies only valid filter values and ignores unknown ones", () => {
  assert.match(portfolio, /filters\.side === "buy" \|\| filters\.side === "sell"/);
  assert.match(portfolio, /filters\.assetType === "stock" \|\| filters\.assetType === "crypto"/);
  assert.match(portfolio, /if \(filters\.symbol\)/);
});
