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

test("the upgrade path reuses the same anonymous rate check before proxying", () => {
  const script = readFileSync(new URL("../scripts/serve.mjs", import.meta.url), "utf8");
  const upgradeAt = script.indexOf('server.on("upgrade"');
  const rateCheckAt = script.indexOf("anonymousRateCheck(req)", upgradeAt);
  const refuseAt = script.indexOf('HTTP/1.1 429', upgradeAt);
  const proxyAt = script.indexOf("const proxy = http.request({", upgradeAt);
  assert.ok(upgradeAt !== -1);
  assert.ok(rateCheckAt !== -1, "the upgrade handler runs anonymousRateCheck");
  assert.ok(refuseAt !== -1, "an over-limit upgrade gets a 429 refusal");
  assert.ok(refuseAt > rateCheckAt, "the 429 refusal comes after the rate check");
  assert.ok(proxyAt > refuseAt, "proxying happens only after the refusal check passes");
  // Same bucket, same window: one client cannot evade the limit by mixing
  // requests and upgrades, so both paths must share one map and one check.
  assert.equal(script.split("rateBuckets = new Map()").length, 2, "one shared bucket map");
  const checks = script.match(/if \(anonymousRateCheck\(req\)\)/g) || [];
  assert.equal(checks.length, 2, "main path and upgrade path both check");
  // The upgrade refusal is a complete HTTP/1.1 429: content-length must
  // match the body, and connection: close must be present.
  const upgradeRefusal = script
    .slice(script.indexOf('server.on("upgrade"'))
    .slice(0, script.slice(script.indexOf('server.on("upgrade"')).indexOf("const proxy = http.request({"));
  assert.match(upgradeRefusal, /content-type: text\/plain; charset=utf-8/);
  assert.match(upgradeRefusal, /content-length: \$\{Buffer\.byteLength\(body\)\}/);
  assert.match(upgradeRefusal, /connection: close/);
  assert.match(upgradeRefusal, /\\r\\n\\r\\n\$\{body\}/, "the 429 body is sent with the response");
  // The socket is destroyed only after the response has flushed, and an
  // error on the socket destroys it immediately so it never lingers.
  assert.match(script, /socket\.end\(\(\) => socket\.destroy\(\)\)/);
  assert.match(script, /socket\.on\("error", \(\) => socket\.destroy\(\)\)/);
  const endFlushAt = script.indexOf("socket.end(() => socket.destroy())");
  const first429At = script.indexOf("HTTP/1.1 429", script.indexOf('server.on("upgrade"'));
  assert.ok(endFlushAt > first429At, "destroy happens in the flush callback after the write");
});

test("upgrade flood refusal, allowed upgrade and window reset behave per address", async () => {
  const { createServer, request } = await import("node:http");
  const { connect } = await import("node:net");
  const { once } = await import("node:events");
  const script = readFileSync(new URL("../scripts/serve.mjs", import.meta.url), "utf8");
  const windowMs = Number(script.match(/RATE_WINDOW_MS = ([\d_]+)/)[1].replaceAll("_", ""));
  const limit = Number(script.match(/RATE_LIMIT = ([\d_]+)/)[1].replaceAll("_", ""));
  assert.ok(windowMs > 0 && limit > 0);

  const internal = createServer();
  internal.on("upgrade", (_req, socket) => {
    socket.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n");
    socket.end();
  });
  await once(internal.listen(0, "127.0.0.1"), "listening");
  const internalPort = internal.address().port;

  // Replicates the inline check from scripts/serve.mjs (the wrapper cannot
  // import the TypeScript limiter), driven through real local sockets.
  const rateBuckets = new Map();
  function check(address) {
    const now = Date.now();
    const windowStart = Math.floor(now / windowMs) * windowMs;
    const bucket = rateBuckets.get(address);
    if (!bucket || bucket.windowStart !== windowStart) {
      rateBuckets.set(address, { windowStart, count: 1 });
      return false;
    }
    bucket.count += 1;
    return bucket.count > limit;
  }

  let refused = 0;
  let allowed = 0;
  const server = createServer();
  server.on("upgrade", (req, socket) => {
    if (check(req.socket.remoteAddress)) {
      refused += 1;
      socket.write("HTTP/1.1 429 Too Many Requests\r\ncontent-type: text/plain; charset=utf-8\r\nconnection: close\r\n\r\nToo many requests.\n");
      socket.end();
      return;
    }
    allowed += 1;
    const proxy = request({
      hostname: "127.0.0.1",
      port: internalPort,
      path: req.url,
      method: req.method,
      headers: req.headers,
    });
    proxy.on("upgrade", (_upstream, upstreamSocket) => {
      socket.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n");
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
      // Neither side sends a close frame, so drop both sockets once the
      // client hangs up; otherwise the servers never finish closing.
      socket.on("close", () => upstreamSocket.destroy());
      upstreamSocket.on("close", () => socket.destroy());
    });
    proxy.on("error", () => socket.destroy());
    proxy.end();
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const port = server.address().port;

  const tryUpgrade = () =>
    new Promise((resolve) => {
      const sock = connect(port, "127.0.0.1");
      let data = "";
      sock.on("connect", () => {
        sock.write(
          `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`,
        );
      });
      sock.on("data", (chunk) => {
        data += chunk.toString("utf8");
        if (/^HTTP\/1\.1 (101|429)/.test(data)) {
          sock.destroy();
          resolve(data.startsWith("HTTP/1.1 429") ? 429 : 101);
        }
      });
      sock.on("error", () => resolve(0));
    });

  // One peer: the first `limit` upgrades are proxied, the next is refused with 429.
  for (let i = 0; i < limit; i += 1) {
    assert.equal(await tryUpgrade(), 101);
  }
  assert.equal(await tryUpgrade(), 429);
  assert.equal(refused, 1);
  assert.equal(allowed, limit);

  // After the fixed window resets, the same peer is allowed again.
  rateBuckets.clear();
  assert.equal(await tryUpgrade(), 101);

  server.close();
  internal.close();
  await once(server, "close");
  await once(internal, "close");
});
