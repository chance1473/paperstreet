import assert from "node:assert/strict";
import test from "node:test";

test("a valid browser error payload parses", async () => {
  const { browserErrorSchema } = await import("../src/lib/validation.ts");
  const parsed = browserErrorSchema.safeParse({
    message: "  Page render failed  ",
    digest: "abc123DEF456",
  });
  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data, { message: "Page render failed", digest: "abc123DEF456" });

  const withoutDigest = browserErrorSchema.safeParse({ message: "Something broke" });
  assert.equal(withoutDigest.success, true);
  assert.equal(withoutDigest.data.digest, undefined);
});

test("an empty or over-long message is refused", async () => {
  const { browserErrorSchema } = await import("../src/lib/validation.ts");
  assert.equal(browserErrorSchema.safeParse({ message: "" }).success, false);
  assert.equal(browserErrorSchema.safeParse({ message: "   " }).success, false);
  assert.equal(browserErrorSchema.safeParse({ message: "x".repeat(301) }).success, false);
  assert.equal(browserErrorSchema.safeParse({ message: "x".repeat(300) }).success, true);
});

test("a malformed digest is refused", async () => {
  const { browserErrorSchema } = await import("../src/lib/validation.ts");
  for (const digest of ["short", "x".repeat(33), "has space", "has-dash", "has_underscore"]) {
    assert.equal(browserErrorSchema.safeParse({ message: "boom", digest }).success, false, digest);
  }
});

test("unexpected fields do not slip through", async () => {
  const { browserErrorSchema } = await import("../src/lib/validation.ts");
  const parsed = browserErrorSchema.safeParse({
    message: "boom",
    stack: "at Object",
    userAgent: "evil",
  });
  assert.equal(parsed.success, false);
});
