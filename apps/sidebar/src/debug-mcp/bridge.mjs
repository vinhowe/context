#!/usr/bin/env node
// Local-to-photon stdio bridge for Context.app's 0600 Unix-domain-socket debug daemon.
// Runs over SSH (`ssh -o BatchMode=yes photon ...`) with zero open TCP ports and keeps the
// per-boot 256-bit bearer token strictly local to photon (never transmitted over SSH).
// Compatible with Node 16+ so it works regardless of non-login shell PATH on macOS.
import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const MAX_LINE_BYTES = 262_144;
const REQUEST_TIMEOUT_MS = 20_000;

const debugDir = process.env.CONTEXT_DEBUG_DIR || join(homedir(), "Library", "Application Support", "Context", "debug");
const socketPath = join(debugDir, "daemon.sock");
const tokenPath = join(debugDir, "token");

function writeResponse(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function sendOnce(rawReq) {
  return new Promise((resolve) => {
    let token;
    try {
      token = readFileSync(tokenPath, "utf8").trim();
    } catch {
      resolve({
        v: 1,
        id: typeof rawReq.id === "string" ? rawReq.id : "",
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: `Context.app debug token not found at ${tokenPath} (is Context.app running?)`,
        },
      });
      return;
    }

    const sock = createConnection(socketPath);
    sock.setEncoding("utf8");
    let settled = false;
    let buf = "";

    const finish = (resp) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.removeAllListeners();
      sock.destroy();
      resolve(resp);
    };

    const timer = setTimeout(() => {
      finish({
        v: 1,
        id: typeof rawReq.id === "string" ? rawReq.id : "",
        ok: false,
        error: { code: "TIMEOUT", message: "Context.app debug daemon timed out" },
      });
    }, REQUEST_TIMEOUT_MS);

    sock.once("error", (err) => {
      const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
      const hint =
        code === "ENOENT" || code === "ECONNREFUSED" ? " (is Context.app running with the updated build?)" : "";
      finish({
        v: 1,
        id: typeof rawReq.id === "string" ? rawReq.id : "",
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: `failed to connect to ${socketPath}: ${err.message}${hint}`,
        },
      });
    });

    sock.on("data", (chunk) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl).trim();
      try {
        finish(JSON.parse(line));
      } catch {
        finish({
          v: 1,
          id: typeof rawReq.id === "string" ? rawReq.id : "",
          ok: false,
          error: { code: "INTERNAL_ERROR", message: "daemon returned malformed JSON" },
        });
      }
    });

    sock.once("end", () => {
      finish({
        v: 1,
        id: typeof rawReq.id === "string" ? rawReq.id : "",
        ok: false,
        error: { code: "INTERNAL_ERROR", message: "daemon closed connection before replying" },
      });
    });

    sock.once("connect", () => {
      const payload = { ...rawReq, token };
      sock.write(`${JSON.stringify(payload)}\n`);
    });
  });
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
let chain = Promise.resolve();

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (Buffer.byteLength(trimmed, "utf8") > MAX_LINE_BYTES) {
    writeResponse({
      v: 1,
      id: "",
      ok: false,
      error: { code: "PAYLOAD_TOO_LARGE", message: "bridge request exceeded size limit" },
    });
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    writeResponse({
      v: 1,
      id: "",
      ok: false,
      error: { code: "INVALID_REQUEST", message: "malformed JSON on bridge stdin" },
    });
    return;
  }
  chain = chain.then(async () => {
    const resp = await sendOnce(parsed);
    writeResponse(resp);
  });
});

rl.on("close", () => {
  void chain.finally(() => process.exit(0));
});
