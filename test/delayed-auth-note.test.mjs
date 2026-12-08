import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("auth screen headline does not claim live prices", () => {
  const screen = readFileSync("src/components/auth/auth-screen.tsx", "utf8");
  assert.doesNotMatch(screen, /Live prices/);
});

test("auth screen headline describes market prices as possibly delayed", () => {
  const screen = readFileSync("src/components/auth/auth-screen.tsx", "utf8");
  assert.match(screen, /Market prices, possibly delayed\./);
});
