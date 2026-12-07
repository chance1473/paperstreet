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

test("home page does not promise live prices", () => {
  const page = readFileSync("src/app/page.tsx", "utf8");
  assert.doesNotMatch(page, /live/i);
  assert.match(page, /Prices may be delayed\./);
});
