// server.ts
import { chmodSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";

// The binary's port must not collide with the port Bun.serve itself binds
// (the platform assigns it via $PORT, commonly 8080): if both want the same
// port, the binary dies with EADDRINUSE and every request times out here.
const INTERNAL_PORT = 18080;
const ROOT_DIR = process.cwd();
const BIN_PATH = join(ROOT_DIR, "norsa-server");

// Vercel's function bundle is read-only, but SQLite needs to create journal
// files next to the database. Copy the bundled DB to /tmp on cold start so
// reads (and writes) work. The copy lives for the life of the instance.
function resolveDatabasePath(): string | undefined {
  const configured = process.env.DB_DATABASE;
  if (!process.env.VERCEL || !configured) {
    return configured;
  }
  const bundled = configured.startsWith("/") ? configured : join(ROOT_DIR, configured);
  if (!existsSync(bundled)) {
    return configured;
  }
  const tmpDir = "/tmp/norsa-db";
  const tmpDb = join(tmpDir, basename(configured));
  if (!existsSync(tmpDb)) {
    mkdirSync(tmpDir, { recursive: true });
    copyFileSync(bundled, tmpDb);
  }
  return tmpDb;
}

const DB_PATH = resolveDatabasePath();

let proc: ReturnType<typeof Bun.spawn> | null = null;
let readyPromise: Promise<void> | null = null;

function ensureServerRunning() {
  if (readyPromise) return readyPromise;

  readyPromise = (async () => {
    if (!existsSync(BIN_PATH)) {
      throw new Error(`Binary not found at ${BIN_PATH}`);
    }

    // Ensure executable permissions in Vercel's read-only filesystem
    try {
      chmodSync(BIN_PATH, 0o755);
    } catch {
      // Ignore if already executable on read-only layer
    }

    // The binary serves dist/ relative to its working directory, and dist/
    // lives next to it in the bundle root, so run it from the root.
    proc = Bun.spawn([BIN_PATH], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: String(INTERNAL_PORT),
        TRUST_PROXY_PROTO: process.env.TRUST_PROXY_PROTO ?? (process.env.VERCEL ? "1" : ""),
        ...(DB_PATH ? { DB_DATABASE: DB_PATH } : {}),
      },
      stdout: "inherit",
      stderr: "inherit",
    });

    // Wait for the binary's HTTP server to accept connections (up to 5s:
    // cold starts walk the whole bundle before listening)
    for (let i = 0; i < 100; i++) {
      try {
        await fetch(`http://127.0.0.1:${INTERNAL_PORT}/`);
        return;
      } catch {
        await Bun.sleep(50);
      }
    }
    throw new Error("Timed out waiting for custom binary to start");
  })().catch((err) => {
    // Allow a retry on the next request instead of caching the failure
    readyPromise = null;
    throw err;
  });

  return readyPromise;
}

Bun.serve({
  // Bind the platform-assigned port explicitly; the default would also
  // read $PORT, but being explicit keeps the internal binary port above
  // the only other listener in play.
  port: Number(process.env.PORT || 3000),
  async fetch(req) {
    try {
      await ensureServerRunning();
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : String(err) },
        { status: 502 },
      );
    }

    const url = new URL(req.url);
    const targetUrl = `http://127.0.0.1:${INTERNAL_PORT}${url.pathname}${url.search}`;

    // Forward headers, method, and body to your binary
    const headers = new Headers(req.headers);
    headers.set("x-forwarded-host", url.host);
    // The binary keep-alives its sockets; ask it to close after responding
    // so the upstream body terminates promptly instead of hanging open.
    headers.set("connection", "close");

    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers,
      body: req.body,
      redirect: "manual",
    });

    // Buffer before returning: streaming the binary's response straight
    // through can leave the platform with an unterminated body (clients
    // then see complete headers but an empty body). A buffered response
    // has a definite end and length, so it always arrives whole.
    const body = await upstream.arrayBuffer();
    console.log(
      `proxy ${req.method} ${url.pathname} -> status=${upstream.status} ` +
        `cl=${upstream.headers.get("content-length")} enc=${upstream.headers.get("content-encoding")} ` +
        `body=${body.byteLength}`,
    );
    const resHeaders = new Headers(upstream.headers);
    resHeaders.delete("content-length");
    return new Response(body, { status: upstream.status, headers: resHeaders });
  },
});