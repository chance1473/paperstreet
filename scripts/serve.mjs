import http from "node:http";
import { spawn } from "node:child_process";

for (const signal of ["SIGHUP", "SIGPIPE", "SIGQUIT", "SIGTERM"]) {
  process.on(signal, () => {});
}
process.on("uncaughtException", (error) => {
  console.error(error);
});
process.on("unhandledRejection", (error) => {
  console.error(error);
});

const port = Number(process.env.PORT || 3000);
const internalPort = port + 1;
const fallback = `<!doctype html>
<html><body>
<table>
  <thead><tr>
    <th>Rank</th><th>Trader</th><th>Invested</th><th>Profit or loss</th><th>Portfolio value</th><th>Return</th>
  </tr></thead>
  <tbody><tr><td colspan="6">No ranked accounts yet.</td></tr></tbody>
</table>
</body></html>`;

let nextReady = false;

function sendFallback(res) {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(fallback);
}

function upstreamHeaders(req) {
  // The public listener knows the peer address. Replace values supplied by the client.
  const address = req.socket.remoteAddress || "local";
  const host = req.headers.host || `127.0.0.1:${port}`;
  return {
    ...req.headers,
    host,
    "x-forwarded-host": host,
    "x-forwarded-for": address,
    "x-real-ip": address,
  };
}

const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 120;
const RATE_MAX_TRACKED = 10_000;
const rateBuckets = new Map();

function anonymousRateCheck(req) {
  const address = req.socket.remoteAddress || "local";
  const now = Date.now();
  const windowStart = Math.floor(now / RATE_WINDOW_MS) * RATE_WINDOW_MS;
  if (rateBuckets.size >= RATE_MAX_TRACKED) {
    for (const [key, bucket] of rateBuckets) {
      if (bucket.windowStart !== windowStart) rateBuckets.delete(key);
    }
    while (rateBuckets.size >= RATE_MAX_TRACKED) {
      rateBuckets.delete(rateBuckets.keys().next().value);
    }
  }
  const bucket = rateBuckets.get(address);
  if (!bucket || bucket.windowStart !== windowStart) {
    rateBuckets.set(address, { windowStart, count: 1 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT;
}

function sendTooManyRequests(res) {
  res.writeHead(429, { "content-type": "text/plain; charset=utf-8" });
  res.end("Too many requests.\n");
}

const server = http.createServer((req, res) => {
  if (anonymousRateCheck(req)) {
    sendTooManyRequests(res);
    return;
  }
  if (!nextReady) {
    sendFallback(res);
    return;
  }

  const proxy = http.request(
    {
      hostname: "127.0.0.1",
      port: internalPort,
      path: req.url,
      method: req.method,
      headers: upstreamHeaders(req),
    },
    (upstream) => {
      const headers = { ...upstream.headers };
      delete headers["transfer-encoding"];
      delete headers["content-length"];
      delete headers.connection;
      res.writeHead(upstream.statusCode || 502, headers);
      upstream.pipe(res);
    },
  );
  proxy.on("error", () => {
    nextReady = false;
    sendFallback(res);
  });
  req.pipe(proxy);
});

server.on("upgrade", (req, socket, head) => {
  if (anonymousRateCheck(req)) {
          const body = "Too many requests.\n";
      socket.write(
        `HTTP/1.1 429 Too Many Requests\r\ncontent-type: text/plain; charset=utf-8\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`,
      );
      socket.end(() => socket.destroy());
      socket.on("error", () => socket.destroy());
      return;
  }
  const proxy = http.request({
    hostname: "127.0.0.1",
    port: internalPort,
    path: req.url,
    method: req.method,
    headers: upstreamHeaders(req),
  });
  proxy.on("upgrade", (upstream, upstreamSocket, upstreamHead) => {
    const headerLines = Object.entries(upstream.headers).flatMap(([key, value]) => {
      const values = Array.isArray(value) ? value : [value];
      return values.filter(Boolean).map((item) => `${key}: ${item}`);
    });
    socket.write(
      `HTTP/1.1 ${upstream.statusCode} ${upstream.statusMessage}\r\n${headerLines.join("\r\n")}\r\n\r\n`,
    );
    if (upstreamHead.length) socket.write(upstreamHead);
    upstreamSocket.pipe(socket);
    socket.pipe(upstreamSocket);
  });
  proxy.on("error", () => socket.destroy());
  if (head.length) proxy.write(head);
  proxy.end();
});
server.on("error", (error) => {
  console.error(error);
});
server.listen(port, "0.0.0.0", () => {
  console.log(`http://127.0.0.1:${port}`);
});
setInterval(() => {}, 60_000);

function markReady() {
  const probe = http.get(`http://127.0.0.1:${internalPort}/leaderboard`, (response) => {
    response.resume();
    if ((response.statusCode || 500) < 500) {
      nextReady = true;
      return;
    }
    setTimeout(markReady, 300);
  });
  probe.on("error", () => setTimeout(markReady, 300));
}

const nextHostname =
  typeof process.env.HOSTNAME === "string" && process.env.HOSTNAME !== ""
    ? process.env.HOSTNAME
    : "127.0.0.1";

const child = spawn(
  "npx",
  ["next", "dev", "--webpack", "--hostname", nextHostname, "--port", String(internalPort)],
  {
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, HOSTNAME: nextHostname, PORT: String(internalPort) },
  },
);

child.on("error", (error) => {
  console.error(error);
});

child.on("exit", (code, signal) => {
  nextReady = false;
  console.error(`next exited ${code ?? signal}`);
});

markReady();
