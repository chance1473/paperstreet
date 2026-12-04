import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { LIMITS, overLimit, resetLimits } from "../src/lib/rate-limit.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("a burst past the limit is refused, then allowed again after the window", () => {
  resetLimits();
  const t0 = 1_000_000;
  for (let i = 0; i < LIMITS.signIn.max; i += 1) {
    assert.equal(overLimit(LIMITS.signIn, "1.2.3.4", t0), false);
  }
  assert.equal(overLimit(LIMITS.signIn, "1.2.3.4", t0), true);
  assert.equal(overLimit(LIMITS.signIn, "5.6.7.8", t0), false);
  assert.equal(overLimit(LIMITS.signIn, "1.2.3.4", t0 + LIMITS.signIn.windowMs + 1), false);
});

test("limits are separate per action", () => {
  resetLimits();
  for (let i = 0; i < LIMITS.reset.max; i += 1) overLimit(LIMITS.reset, "u1", 5);
  assert.equal(overLimit(LIMITS.reset, "u1", 5), true);
  assert.equal(overLimit(LIMITS.order, "u1", 5), false);
});

test("confirmation keeps its own limit of eight attempts per minute", () => {
  resetLimits();
  const subject = "1.2.3.4";
  for (let i = 0; i < 8; i += 1) {
    assert.equal(overLimit(LIMITS.confirmation, subject, 0), false);
  }
  assert.equal(overLimit(LIMITS.confirmation, subject, 0), true);
  assert.equal(overLimit(LIMITS.signIn, subject, 0), false);
  assert.equal(overLimit(LIMITS.confirmation, subject, 60_000), false);
});
for (const [action, limit, allowed, windowMs] of [
  ["order", LIMITS.order, 30, 60_000],
  ["reset", LIMITS.reset, 3, 600_000],
  ["password", LIMITS.password, 5, 600_000],
]) {
  test(`${action} refuses excess attempts per account until its window resets`, () => {
    resetLimits();
    const now = 1_000_000;
    for (let attempt = 0; attempt < allowed; attempt += 1) {
      assert.equal(overLimit(limit, "account-one", now), false);
    }
    assert.equal(overLimit(limit, "account-one", now), true);
    assert.equal(overLimit(limit, "account-two", now), false);
    assert.equal(overLimit(limit, "account-one", now + windowMs - 1), true);
    assert.equal(overLimit(limit, "account-one", now + windowMs), false);
  });
}

test("sign-in and sign-up run on the server behind a limit", () => {
  const actions = read("src/lib/actions/auth.ts");
  assert.ok(actions.indexOf("overLimit(LIMITS.signIn") < actions.indexOf("signInWithPassword"));
  assert.ok(actions.indexOf("overLimit(LIMITS.signUp") < actions.indexOf("auth.signUp"));
  const forms = read("src/components/auth/auth-forms.tsx");
  assert.doesNotMatch(forms, /signInWithPassword|auth\.signUp/);
});

test("every costly action checks its limit before doing work", () => {
  const trade = read("src/lib/actions/trade.ts");
  assert.ok(trade.indexOf("overLimit(LIMITS.order") < trade.indexOf("createAdminClient()"));
  const settings = read("src/lib/actions/settings.ts");
  assert.ok(settings.indexOf("overLimit(LIMITS.password") < settings.indexOf("signInWithPassword"));
  assert.ok(settings.indexOf("overLimit(LIMITS.reset") < settings.indexOf("reset_paper_account"));
});

test("quotes and bars share a per-user limit and refuse before fetching market data", () => {
  for (const [route, subject, provider] of [
    ["quotes", "data.user.id", "getQuotes"],
    ["bars", "user.id", "getBars"],
  ]) {
    const text = read(`src/app/api/${route}/route.ts`);
    const guard = text.indexOf(`overLimit(LIMITS.marketData, ${subject})`);
    const refusal = text.indexOf("status: 429", guard);
    const fetch = text.indexOf(`${provider}(`);
    assert.ok(guard >= 0 && refusal > guard && fetch > refusal, route);
  }

  resetLimits();
  const now = 1_000_000;
  for (let request = 0; request < 120; request += 1) {
    assert.equal(overLimit(LIMITS.marketData, "account-one", now), false);
  }
  assert.equal(overLimit(LIMITS.marketData, "account-one", now), true);
  assert.equal(overLimit(LIMITS.marketData, "account-two", now), false);
  assert.equal(overLimit(LIMITS.marketData, "account-one", now + 60_000), false);
});

test("a refusal is logged once, an allowed call is silent, and secrets are redacted", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "paperstreet-rate-"));
  const file = path.join(dir, "journey-errors.log");
  const previousFile = process.env.JOURNEY_ERROR_LOG;
  t.after(() => {
    if (previousFile === undefined) delete process.env.JOURNEY_ERROR_LOG;
    else process.env.JOURNEY_ERROR_LOG = previousFile;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.JOURNEY_ERROR_LOG = file;
  resetLimits();

  const subject = '1.2.3.4 password=plain-fixture token=tok-fixture api_key=key-fixture';
  const now = 1_000_000;
  for (let i = 0; i < LIMITS.signIn.max; i += 1) {
    assert.equal(overLimit(LIMITS.signIn, subject, now), false);
  }
  assert.equal(existsSync(file), false);

  assert.equal(overLimit(LIMITS.signIn, subject, now), true);
  const lines = readFileSync(file, "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.source, "rate-limit");
  assert.match(entry.message, new RegExp(LIMITS.signIn.name));
  assert.match(entry.message, /1\.2\.3\.4/);
  assert.match(entry.message, /password=\[redacted\]/);
  assert.match(entry.message, /token=\[redacted\]/);
  assert.match(entry.message, /api_key=\[redacted\]/);
  assert.doesNotMatch(lines[0], /plain-fixture|tok-fixture|key-fixture/);

  assert.equal(overLimit(LIMITS.signIn, "5.6.7.8", now), false);
  assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 1);

  resetLimits();
  assert.equal(overLimit(LIMITS.signIn, subject, now), false);
  assert.equal(readFileSync(file, "utf8").trim().split("\n").length, 1);
});

test("declared windows and caps stay the published limits", () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(LIMITS).map(([key, limit]) => [key, [limit.name, limit.max, limit.windowMs]])),
    {
      signIn: ["sign-in", 8, 60_000],
      confirmation: ["email-confirm", 8, 60_000],
      signUp: ["sign-up", 5, 10 * 60_000],
      order: ["order", 30, 60_000],
      reset: ["account-reset", 3, 10 * 60_000],
      password: ["password-change", 5, 10 * 60_000],
      marketData: ["market-data", 120, 60_000],
    },
  );
});
