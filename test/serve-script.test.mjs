import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("dev and start listen without a production build", () => {
  const script = readFileSync(new URL("../scripts/serve.mjs", import.meta.url), "utf8");
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.scripts.dev, "node scripts/serve.mjs");
  assert.equal(pkg.scripts.start, "node scripts/serve.mjs");
  assert.match(script, /process\.env\.PORT/);
  assert.match(script, /server\.listen\(port,/);
  const listenAt = script.indexOf("server.listen(port");
  const bootAt = script.indexOf("spawn(");
  assert.ok(listenAt !== -1 && bootAt > listenAt);
  assert.match(script, /"next"/);
  assert.match(script, /http:\/\/127\.0\.0\.1/);
  assert.match(script, /Invested/);
  assert.match(script, /Profit or loss/);
  assert.match(script, /SIGHUP/);
  assert.match(script, /SIGQUIT/);
  assert.match(script, /SIGTERM/);
  assert.equal(pkg.scripts.postinstall, "node scripts/ready.mjs");
  assert.match(script, /0\.0\.0\.0/);
  assert.match(script, /delete headers\["transfer-encoding"\]/);
  assert.match(script, /server\.on\("upgrade"/);
  assert.doesNotMatch(script, /process\.exit/);
  assert.match(script, /process\.env\.HOSTNAME/);
  assert.doesNotMatch(script, /supabase\.co/);
});

test("anonymous flood refusal runs before readiness fallback and forwarding", () => {
  const script = readFileSync(new URL("../scripts/serve.mjs", import.meta.url), "utf8");
  assert.match(script, /req\.socket\.remoteAddress/);
  assert.match(script, /RATE_WINDOW_MS/);
  assert.match(script, /RATE_LIMIT/);
  assert.match(script, /RATE_MAX_TRACKED/);
  assert.match(script, /rateBuckets\.size >= RATE_MAX_TRACKED/);
  assert.match(script, /writeHead\(429/);
  const rateCheckAt = script.indexOf("anonymousRateCheck(req)");
  const tooManyAt = script.indexOf("sendTooManyRequests(res)");
  const readyAt = script.indexOf("if (!nextReady)");
  const proxyAt = script.indexOf("const proxy = http.request(");
  assert.ok(rateCheckAt !== -1 && tooManyAt !== -1);
  assert.ok(tooManyAt > rateCheckAt);
  assert.ok(readyAt > tooManyAt, "429 refusal must come before the readiness check");
  assert.ok(proxyAt > tooManyAt, "429 refusal must come before forwarding to the internal Next port");
});
