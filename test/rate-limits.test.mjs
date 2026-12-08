import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { LIMITS, overLimit, refuse, resetLimits } from "../src/lib/rate-limit.ts";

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
test("refuse returns null when the call is allowed, and a refusal when over the limit", () => {
  resetLimits();
  const now = 1_000_000;
  for (let i = 0; i < LIMITS.signIn.max; i += 1) {
    assert.equal(refuse(LIMITS.signIn, "9.9.9.9", now), null);
  }
  const refusal = refuse(LIMITS.signIn, "9.9.9.9", now);
  assert.deepEqual(refusal, { ok: false, message: "Too many attempts. Wait a few minutes and try again." });
});

test("refuse falls back to the shared wording when no caller message is given", () => {
  resetLimits();
  const now = 2_000_000;
  for (let i = 0; i < LIMITS.signIn.max; i += 1) {
    assert.equal(refuse(LIMITS.signIn, "7.7.7.7", now), null);
  }
  assert.deepEqual(refuse(LIMITS.signIn, "7.7.7.7", now), {
    ok: false,
    message: "Too many attempts. Wait a few minutes and try again.",
  });
});

test("refuse returns the caller's own message when one is given", () => {
  resetLimits();
  const now = 3_000_000;
  for (let i = 0; i < LIMITS.signIn.max; i += 1) {
    assert.equal(refuse(LIMITS.signIn, "6.6.6.6", now), null);
  }
  assert.deepEqual(refuse(LIMITS.signIn, "6.6.6.6", now, "Too many confirmation attempts. Wait a minute and try again."), {
    ok: false,
    message: "Too many confirmation attempts. Wait a minute and try again.",
  });
});

test("the refusal message matches the wording used by the server actions",()=>{
const auth=read("src/lib/actions/auth.ts");
assert.match(auth,/refuse\(LIMITS\.signIn/);
assert.match(auth,/refuse\(LIMITS\.signUp/);
assert.doesNotMatch(auth,/TOO_MANY/);
resetLimits();
for(let i=0;i<LIMITS.signIn.max;i+=1)refuse(LIMITS.signIn,"8.8.8.8",1);
assert.equal(refuse(LIMITS.signIn,"8.8.8.8",1)?.message,"Too many attempts. Wait a few minutes and try again.");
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

test("profile and watchlist limits refuse excess calls per user until the window resets", () => {
  for (const limit of [LIMITS.profileUpdate, LIMITS.watchlist]) {
    resetLimits();
    const now = 1_000_000;
    for (let attempt = 0; attempt < limit.max; attempt += 1) {
      assert.equal(overLimit(limit, "account-one", now), false);
    }
    assert.equal(overLimit(limit, "account-one", now), true);
    assert.equal(overLimit(limit, "account-two", now), false);
    assert.equal(overLimit(limit, "account-one", now + limit.windowMs - 1), true);
    assert.equal(overLimit(limit, "account-one", now + limit.windowMs), false);
  }
});

test("sign-in and sign-up run on the server behind a limit", () => {
  const actions = read("src/lib/actions/auth.ts");
  assert.ok(actions.indexOf("refuse(LIMITS.signIn")<actions.indexOf("signInWithPassword"));
assert.ok(actions.indexOf("refuse(LIMITS.signUp")<actions.indexOf("auth.signUp"));
  const forms = read("src/components/auth/auth-forms.tsx");
  assert.doesNotMatch(forms, /signInWithPassword|auth\.signUp/);
});

test("every costly action checks its limit before doing work", () => {
  const trade = read("src/lib/actions/trade.ts");
  assert.ok(trade.indexOf("overLimit(LIMITS.order") < trade.indexOf("createAdminClient()"));
  const settings = read("src/lib/actions/settings.ts");
  assert.ok(settings.indexOf("overLimit(LIMITS.password") < settings.indexOf("signInWithPassword"));
  assert.ok(settings.indexOf("overLimit(LIMITS.reset") < settings.indexOf("reset_paper_account"));
  assert.ok(
    settings.indexOf("overLimit(LIMITS.profileUpdate") < settings.indexOf("profileSchema.safeParse"),
  );
  const watchlist = read("src/lib/actions/watchlist.ts");
  assert.ok(
    watchlist.indexOf("overLimit(LIMITS.watchlist") < watchlist.indexOf("getQuote("),
    "add guard before the quote fetch",
  );
  assert.ok(
    watchlist.lastIndexOf("overLimit(LIMITS.watchlist") < watchlist.indexOf('.delete()'),
    "remove guard before the delete",
  );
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

test("page renders refuse bursts per address until the window resets", () => {
  resetLimits();
  const now = 1_000_000;
  for (let request = 0; request < LIMITS.pageRender.max; request += 1) {
    assert.equal(overLimit(LIMITS.pageRender, "1.2.3.4", now), false);
  }
  assert.equal(overLimit(LIMITS.pageRender, "1.2.3.4", now), true);
  assert.equal(overLimit(LIMITS.pageRender, "5.6.7.8", now), false);
  assert.equal(overLimit(LIMITS.pageRender, "1.2.3.4", now + LIMITS.pageRender.windowMs - 1), true);
  assert.equal(overLimit(LIMITS.pageRender, "1.2.3.4", now + LIMITS.pageRender.windowMs), false);
});

test("the api pre-auth limit refuses bursts per address and stays above marketData", () => {
  resetLimits();
  const now = 1_000_000;
  for (let request = 0; request < LIMITS.apiPreAuth.max; request += 1) {
    assert.equal(overLimit(LIMITS.apiPreAuth, "1.2.3.4", now), false);
  }
  assert.equal(overLimit(LIMITS.apiPreAuth, "1.2.3.4", now), true);
  assert.equal(overLimit(LIMITS.apiPreAuth, "5.6.7.8", now), false);
  assert.equal(overLimit(LIMITS.apiPreAuth, "1.2.3.4", now + LIMITS.apiPreAuth.windowMs), false);
  assert.ok(LIMITS.apiPreAuth.max > LIMITS.marketData.max);
});

test("page and api pre-auth limits are independent subjects", () => {
  resetLimits();
  for (let request = 0; request < LIMITS.pageRender.max; request += 1) {
    overLimit(LIMITS.pageRender, "1.2.3.4", 7);
  }
  assert.equal(overLimit(LIMITS.pageRender, "1.2.3.4", 7), true);
  assert.equal(overLimit(LIMITS.apiPreAuth, "1.2.3.4", 7), false);
});

test("new per-flow limits refuse excess attempts and do not block each other", () => {
  resetLimits();
  const now = 1_000_000;
  for (const limit of [LIMITS.profileUpdate, LIMITS.watchlistAdd, LIMITS.watchlistRemove]) {
    assert.ok(Number.isFinite(limit.max) && limit.max > 0, `${limit.name}: bounded max`);
    assert.ok(limit.windowMs > 0, `${limit.name}: bounded window`);
  }
  for (const limit of [LIMITS.profileUpdate, LIMITS.watchlistAdd, LIMITS.watchlistRemove]) {
    resetLimits();
    for (let attempt = 0; attempt < limit.max; attempt += 1) {
      assert.equal(overLimit(limit, "account-one", now), false);
    }
    assert.equal(overLimit(limit, "account-one", now), true);
    assert.equal(overLimit(limit, "account-two", now), false);
    assert.equal(overLimit(limit, "account-one", now + limit.windowMs - 1), true);
    assert.equal(overLimit(limit, "account-one", now + limit.windowMs), false);
  }
  // Exhausting one new limit leaves the other new limits and the existing ones open.
  resetLimits();
  for (let attempt = 0; attempt <= LIMITS.watchlistAdd.max; attempt += 1) {
    overLimit(LIMITS.watchlistAdd, "account-one", now);
  }
  assert.equal(overLimit(LIMITS.watchlistAdd, "account-one", now), true);
  assert.equal(overLimit(LIMITS.watchlistRemove, "account-one", now), false);
  assert.equal(overLimit(LIMITS.profileUpdate, "account-one", now), false);
  assert.equal(overLimit(LIMITS.watchlist, "account-one", now), false);
  assert.equal(overLimit(LIMITS.order, "account-one", now), false);
});

test("the proxy refuses page floods before the supabase environment check", () => {
  const proxy = read("src/proxy.ts");
  const guard = proxy.indexOf("overLimit(LIMITS.pageRender");
  const envCheck = proxy.indexOf("NEXT_PUBLIC_SUPABASE_URL");
  assert.ok(guard >= 0 && guard < envCheck, "page guard must run before the env check");
  assert.match(proxy, /request\.method === "GET"/);
  assert.match(proxy, /pathname\.startsWith\("\/api"\)/);
  assert.match(proxy, /pathname\.startsWith\("\/auth"\)/);
  assert.match(proxy, /status: 429/);
});

test("quotes and bars check the anonymous limit before the session lookup", () => {
  for (const [route, sessionCall] of [
    ["quotes", "supabase.auth.getUser"],
    ["bars", "await getSessionUser()"],
  ]) {
    const text = read(`src/app/api/${route}/route.ts`);
    const anon = text.indexOf("overLimit(LIMITS.apiPreAuth");
    const session = text.indexOf(sessionCall);
    const perUser = text.indexOf("overLimit(LIMITS.marketData");
    assert.ok(anon >= 0 && session > anon, `${route}: anonymous guard before session`);
    assert.ok(perUser > session, `${route}: per-user guard after session`);
  }
});
