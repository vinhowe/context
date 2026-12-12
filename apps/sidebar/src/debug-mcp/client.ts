// Transport client for Context.app's Unix-domain-socket debug daemon.
// Automatically chooses:
//   1. Direct local Unix socket (on macOS/photon or when `CONTEXT_DEBUG_DIR` is set), OR
//   2. Zero-port SSH stdio bridge (`ssh -o BatchMode=yes <host> node .../bridge.mjs`) when
//      running on a remote machine (e.g. neutron -> photon), auto-reconnecting across restarts.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEBUG_PROTOCOL_VERSION,
  parseDebugResponse,
  type DebugMethod,
  type DebugMethodParamsMap,
  type DebugResponseEnvelope,
} from "$shared/debug-protocol";

const REQUEST_TIMEOUT_MS = 20_000;
const SSH_CONNECT_TIMEOUT_S = "5";
const DEFAULT_REMOTE_BRIDGE_PATH = "~/dev/note-agent/apps/sidebar/src/debug-mcp/bridge.mjs";

export interface DebugClientConfig {
  /** Local debug directory containing `daemon.sock` and `token`. */
  readonly debugDir?: string;
  /** Remote SSH host (e.g. "photon") when Context.app runs on another machine. */
  readonly sshHost?: string;
  /** Remote path to `bridge.mjs` on `sshHost`. */
  readonly remoteBridgePath?: string;
}

export class DebugClientError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

function readDeployMacHostFromEnv(startDir: string): string | undefined {
  let dir = startDir;
  for (let i = 0; i < 8; i++) {
    const envFile = join(dir, ".env");
    if (existsSync(envFile)) {
      try {
        const text = readFileSync(envFile, "utf8");
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || line.startsWith("#")) continue;
          const eq = line.indexOf("=");
          if (eq <= 0) continue;
          const k = line.slice(0, eq).trim();
          if (k !== "DEPLOY_MAC_HOST") continue;
          const v = line
            .slice(eq + 1)
            .trim()
            .replace(/^["']|["']$/g, "");
          if (v) return v;
        }
      } catch {
        /* ignore unreadable .env */
      }
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/** Resolve default local debug dir or SSH host from environment + repo `.env`. */
function resolveDefaultClientConfig(): DebugClientConfig {
  const envDir = nonEmpty(process.env.CONTEXT_DEBUG_DIR);
  if (envDir) return { debugDir: envDir };

  const macDefaultDir = join(homedir(), "Library", "Application Support", "Context", "debug");
  if (process.platform === "darwin") {
    return { debugDir: macDefaultDir };
  }

  const envHost = nonEmpty(process.env.CONTEXT_DEBUG_SSH_HOST) ?? nonEmpty(process.env.DEPLOY_MAC_HOST);
  const here = dirname(fileURLToPath(import.meta.url));
  const sshHost = envHost ?? readDeployMacHostFromEnv(resolve(here, "../../..")) ?? "photon";
  const remoteBridgePath = nonEmpty(process.env.CONTEXT_DEBUG_REMOTE_BRIDGE) ?? DEFAULT_REMOTE_BRIDGE_PATH;
  return { sshHost, remoteBridgePath };
}

function requestOverLocalUnixSocket(
  debugDir: string,
  req: { readonly v: 1; readonly id: string; readonly method: DebugMethod; readonly params: unknown },
): Promise<DebugResponseEnvelope> {
  const socketPath = join(debugDir, "daemon.sock");
  const tokenPath = join(debugDir, "token");
  let token: string;
  try {
    token = readFileSync(tokenPath, "utf8").trim();
  } catch {
    return Promise.reject(
      new DebugClientError(
        "DAEMON_UNAVAILABLE",
        `Context.app debug token not found at ${tokenPath} (is Context.app running?)`,
      ),
    );
  }

  return new Promise((resolvePromise, rejectPromise) => {
    const sock = createConnection(socketPath);
    sock.setEncoding("utf8");
    let settled = false;
    let buf = "";

    const finish = (err: Error | null, resp?: DebugResponseEnvelope) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.removeAllListeners();
      sock.destroy();
      if (err) rejectPromise(err);
      else if (resp) resolvePromise(resp);
    };

    const timer = setTimeout(() => {
      finish(new DebugClientError("TIMEOUT", `debug daemon request "${req.method}" timed out`));
    }, REQUEST_TIMEOUT_MS);
    timer.unref();

    sock.once("error", (err: NodeJS.ErrnoException) => {
      const hint = err.code === "ENOENT" || err.code === "ECONNREFUSED" ? " (is Context.app running?)" : "";
      finish(new DebugClientError("DAEMON_UNAVAILABLE", `cannot connect to ${socketPath}: ${err.message}${hint}`));
    });

    sock.on("data", (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl).trim();
      try {
        const parsed = parseDebugResponse(JSON.parse(line) as unknown);
        if (!parsed) finish(new DebugClientError("INTERNAL_ERROR", "daemon returned invalid response envelope"));
        else finish(null, parsed);
      } catch {
        finish(new DebugClientError("INTERNAL_ERROR", "daemon returned malformed JSON"));
      }
    });

    sock.once("end", () => {
      finish(new DebugClientError("DAEMON_UNAVAILABLE", "daemon closed connection before replying"));
    });

    sock.once("connect", () => {
      sock.write(`${JSON.stringify({ ...req, token })}\n`);
    });
  });
}

class SshBridgeSession {
  private readonly sshHost: string;
  private readonly remoteBridgePath: string;
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private stderrTail = "";
  private readonly pending = new Map<
    string,
    {
      readonly resolve: (resp: DebugResponseEnvelope) => void;
      readonly reject: (err: Error) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  >();

  constructor(sshHost: string, remoteBridgePath: string) {
    this.sshHost = sshHost;
    this.remoteBridgePath = remoteBridgePath;
  }

  private ensureProcess(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child;
    this.buffer = "";
    this.stderrTail = "";
    // Run the zero-dep bridge on photon; path includes Homebrew + pnpm Node without requiring interactive shell.
    const remoteCmd = `export PATH="$HOME/Library/pnpm/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; exec node ${this.remoteBridgePath}`;
    const child = spawn(
      "ssh",
      [
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        `ConnectTimeout=${SSH_CONNECT_TIMEOUT_S}`,
        "-o",
        "ServerAliveInterval=15",
        "-o",
        "ServerAliveCountMax=3",
        this.sshHost,
        remoteCmd,
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-1000);
    });
    child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      let nl = this.buffer.indexOf("\n");
      while (nl >= 0) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (line) this.handleLine(line);
        nl = this.buffer.indexOf("\n");
      }
    });
    const failAll = (reason: string) => {
      if (this.child === child) this.child = null;
      const err = new DebugClientError("SSH_BRIDGE_CLOSED", reason);
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.reject(err);
      }
    };
    child.once("error", (err) => failAll(`ssh bridge failed to spawn: ${err.message}`));
    child.once("close", (code, sig) => {
      const detail = this.stderrTail.trim();
      failAll(
        `ssh bridge to ${this.sshHost} exited (code=${String(code)}, sig=${String(sig)})${detail ? `: ${detail}` : ""}`,
      );
    });
    this.child = child;
    return child;
  }

  private handleLine(line: string): void {
    let parsed: DebugResponseEnvelope | null = null;
    try {
      parsed = parseDebugResponse(JSON.parse(line) as unknown);
    } catch {
      parsed = null;
    }
    if (!parsed) return;
    const p = this.pending.get(parsed.id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(parsed.id);
    p.resolve(parsed);
  }

  send(req: {
    readonly v: 1;
    readonly id: string;
    readonly method: DebugMethod;
    readonly params: unknown;
  }): Promise<DebugResponseEnvelope> {
    return new Promise((resolvePromise, rejectPromise) => {
      const child = this.ensureProcess();
      const timer = setTimeout(() => {
        this.pending.delete(req.id);
        rejectPromise(new DebugClientError("TIMEOUT", `ssh debug request "${req.method}" timed out`));
      }, REQUEST_TIMEOUT_MS);
      timer.unref();
      this.pending.set(req.id, { resolve: resolvePromise, reject: rejectPromise, timer });
      child.stdin.write(`${JSON.stringify(req)}\n`, (err) => {
        if (!err) return;
        const p = this.pending.get(req.id);
        if (!p) return;
        clearTimeout(p.timer);
        this.pending.delete(req.id);
        rejectPromise(new DebugClientError("SSH_BRIDGE_CLOSED", `ssh stdin write failed: ${err.message}`));
      });
    });
  }

  close(): void {
    const child = this.child;
    this.child = null;
    if (child && !child.killed) child.kill("SIGTERM");
  }
}

export class ContextDebugClient {
  private readonly config: DebugClientConfig;
  private readonly sshBridge: SshBridgeSession | null;
  private nextId = 1;

  constructor(config?: DebugClientConfig) {
    this.config = config ?? resolveDefaultClientConfig();
    this.sshBridge =
      !this.config.debugDir && this.config.sshHost
        ? new SshBridgeSession(this.config.sshHost, this.config.remoteBridgePath ?? DEFAULT_REMOTE_BRIDGE_PATH)
        : null;
  }

  async call<M extends DebugMethod>(method: M, params: DebugMethodParamsMap[M]): Promise<unknown> {
    const req = {
      v: DEBUG_PROTOCOL_VERSION,
      id: `mcp-${String(this.nextId++)}`,
      method,
      params,
    } as const;

    let resp: DebugResponseEnvelope;
    if (this.config.debugDir) {
      resp = await requestOverLocalUnixSocket(this.config.debugDir, req);
    } else if (this.sshBridge) {
      try {
        resp = await this.sshBridge.send(req);
      } catch (err) {
        // Retry once transparently if the SSH bridge exited (e.g. after sleep/network blip).
        if (err instanceof DebugClientError && err.code === "SSH_BRIDGE_CLOSED") {
          resp = await this.sshBridge.send({ ...req, id: `mcp-${String(this.nextId++)}` });
        } else {
          throw err;
        }
      }
    } else {
      throw new DebugClientError("DAEMON_UNAVAILABLE", "no debugDir or sshHost configured");
    }

    if (!resp.ok) {
      throw new DebugClientError(resp.error.code, resp.error.message);
    }
    return resp.result;
  }

  close(): void {
    this.sshBridge?.close();
  }
}
