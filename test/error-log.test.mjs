import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

// The route imports through the "@/" alias, which plain node does not resolve.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) {
      const root = pathToFileURL(path.join(process.cwd(), "src/")).href;
      return next(new URL(specifier.slice(2) + ".ts", root).href, context);
    }
    return next(specifier, context);
  },
});

test("a deliberate journey error is stored with its source and without secrets", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "paperstreet-errors-"));
  const file = path.join(dir, "journey-errors.log");
  const previousFile = process.env.JOURNEY_ERROR_LOG;
  t.after(() => {
    if (previousFile === undefined) delete process.env.JOURNEY_ERROR_LOG;
    else process.env.JOURNEY_ERROR_LOG = previousFile;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.JOURNEY_ERROR_LOG = file;

  const { recordJourneyError } = await import("../src/lib/errors.ts");
  recordJourneyError("order", new Error(
    'deliberate-journey-failure password=plain-fixture {"api_key":"json-fixture"} Authorization: Bearer bearer-fixture',
  ));

  const stored = readFileSync(file, "utf8");
  const entry = JSON.parse(stored);
  assert.equal(entry.source, "order");
  assert.equal(entry.message,
    'deliberate-journey-failure password=[redacted] {"api_key"=[redacted]} Authorization=[redacted]');
  assert.doesNotMatch(stored, /plain-fixture|json-fixture|bearer-fixture/);
});

test("the errors route records the real browser message after the guards", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "paperstreet-errors-"));
  const file = path.join(dir, "journey-errors.log");
  const previousFile = process.env.JOURNEY_ERROR_LOG;
  t.after(() => {
    if (previousFile === undefined) delete process.env.JOURNEY_ERROR_LOG;
    else process.env.JOURNEY_ERROR_LOG = previousFile;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.JOURNEY_ERROR_LOG = file;

  const { POST } = await import("../src/app/api/errors/route.ts");
  const response = await POST(new Request("http://127.0.0.1/api/errors", {
    method: "POST",
    headers: { "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ message: "real-browser-boom password=«redacted»", digest: "abc123DEF456" }),
  }));
  assert.equal(response.status, 200);

  const stored = readFileSync(file, "utf8");
  const entry = JSON.parse(stored);
  assert.equal(entry.source, "page");
  assert.equal(entry.message, "real-browser-boom password=[redacted] (digest: abc123DEF456)");
  assert.doesNotMatch(stored, /Page render failed/);
});

test("the errors route keeps the fixed message when the body is missing or invalid", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "paperstreet-errors-"));
  const file = path.join(dir, "journey-errors.log");
  const previousFile = process.env.JOURNEY_ERROR_LOG;
  t.after(() => {
    if (previousFile === undefined) delete process.env.JOURNEY_ERROR_LOG;
    else process.env.JOURNEY_ERROR_LOG = previousFile;
    rmSync(dir, { recursive: true, force: true });
  });
  process.env.JOURNEY_ERROR_LOG = file;

  const { POST } = await import("../src/app/api/errors/route.ts");
  for (const body of [undefined, "not json", JSON.stringify({ message: "" }),
    JSON.stringify({ message: "boom", digest: "bad digest" }),
    JSON.stringify({ message: "boom", extra: "no" })]) {
    const init = { method: "POST", headers: { "sec-fetch-site": "same-origin" } };
    if (body !== undefined) init.body = body;
    const response = await POST(new Request("http://127.0.0.1/api/errors", init));
    assert.equal(response.status, 200);
  }

  const lines = readFileSync(file, "utf8").trim().split("\n");
  assert.equal(lines.length, 5);
  for (const line of lines) {
    const entry = JSON.parse(line);
    assert.equal(entry.source, "page");
    assert.equal(entry.message, "Page render failed");
  }
});

test("quotes, bars, and sign-up record failures the owner can print", () => {
  for (const file of ["src/app/api/quotes/route.ts", "src/app/api/bars/route.ts"]) {
    assert.match(readFileSync(file, "utf8"), /recordJourneyError\("market-data"/);
  }
  assert.match(readFileSync("src/lib/actions/auth.ts", "utf8"), /recordJourneyError\("sign-up"/);
  assert.match(readFileSync("package.json", "utf8"), /"errors": "node scripts\/show-errors.mjs"/);
  assert.match(readFileSync("src/app/global-error.tsx", "utf8"), /useReportPageError/);
  assert.match(readFileSync("src/app/(platform)/error.tsx", "utf8"), /useReportPageError/);
  assert.match(readFileSync("src/components/errors/use-report-page-error.ts", "utf8"), /\/api\/errors/);
});

test("redaction removes bearer values and quoted credentials", async () => {
  const { redact } = await import("../src/lib/errors.ts");
  const message =
    'Authorization: Bearer opaque-token {"password":"quoted secret","api_key":"key with \\"quote\\""}';
  const redacted = redact(message);
  assert.equal(redacted, 'Authorization=[redacted] {"password"=[redacted],"api_key"=[redacted]}');
});
