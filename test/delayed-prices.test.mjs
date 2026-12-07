import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("delayed note renders the delayed prices text", () => {
  const note = readFileSync("src/components/market/delayed-note.tsx", "utf8");
  assert.match(note, /Prices may be delayed\./);
});

test("quote table renders the shared delayed note", () => {
  const table = readFileSync("src/components/market/quote-table.tsx", "utf8");
  assert.match(table, /DelayedNote/);
  assert.match(table, /import \{ DelayedNote \} from "@\/components\/market\/delayed-note"/);
});

function assertSingleDelayedNote(source) {
  const uses = source.match(/<DelayedNote/g) ?? [];
  assert.ok(uses.length === 1, `expected exactly one DelayedNote render, found ${uses.length}`);
  assert.match(source, /import \{ DelayedNote \} from "@\/components\/market\/delayed-note"/);
}

test("markets page renders the shared delayed note once", () => {
  const page = readFileSync("src/app/(platform)/markets/page.tsx", "utf8");
  assertSingleDelayedNote(page);
});

test("watchlist page renders the shared delayed note once", () => {
  const page = readFileSync("src/app/(platform)/watchlist/page.tsx", "utf8");
  assertSingleDelayedNote(page);
});
