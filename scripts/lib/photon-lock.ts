#!/usr/bin/env node
// Crash-safe cross-worktree kernel `fcntl.flock` on `photon:/tmp/<name>-photon.lock`.
// Exports `acquirePhotonLock` for TS scripts and runs as a CLI wrapper:
//   node scripts/lib/photon-lock.ts <name> <label> -- <cmd...>
import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { resolve } from "node:path";

const LOCK_PY = `import base64,fcntl,os,signal,sys
p,h=base64.b64decode(sys.argv[2]).decode('utf-8','replace'),base64.b64decode(sys.argv[3]).decode('utf-8','replace')
fd=os.open(p,os.O_CREAT|os.O_RDWR,0o666)
try: os.chmod(p,0o666)
except OSError: pass
try: fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
except BlockingIOError:
 os.lseek(fd,0,os.SEEK_SET); print('WAITING '+(os.read(fd,512).decode('utf-8','replace').strip() or 'unknown'),flush=True); fcntl.flock(fd,fcntl.LOCK_EX)
os.lseek(fd,0,os.SEEK_SET); os.ftruncate(fd,0); os.write(fd,(h+'\\n').encode('utf-8')); print('ACQUIRED',flush=True)
signal.signal(signal.SIGTERM,lambda *_:sys.exit(0)); signal.signal(signal.SIGHUP,lambda *_:sys.exit(0))
try: sys.stdin.read(1)
except Exception: pass`;

const lockEnvVar = (name: string): string => `PHOTON_LOCK_HELD_${name.replace(/[^A-Za-z0-9]+/g, "_")}`;
const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");

function spawnLockSsh(host: string, lockName: string, label: string) {
  const hostName = (hostname().split(".")[0] ?? "") || "unknown";
  const holder = `${label} host=${hostName} pid=${String(process.pid)} started=${new Date().toISOString().replace(/\.\d{3}Z$/, "Z")}`;
  const py = `python3 -u -c 'import base64,sys; exec(base64.b64decode(sys.argv[1]).decode())' ${b64(LOCK_PY)} ${b64(`/tmp/${lockName}-photon.lock`)} ${b64(holder)}`;
  const args = ["-o", "BatchMode=yes", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3", host, py];
  return spawn("ssh", args, { stdio: ["pipe", "pipe", "inherit"] });
}

/** Acquire a crash-safe remote `flock` on `host:/tmp/<lockName>-photon.lock`; returns a release callback. */
export function acquirePhotonLock(host: string, label: string, lockName = "canvas-ipad"): Promise<() => void> {
  const envKey = lockEnvVar(lockName);
  if (process.env[envKey] === "1" || (lockName === "canvas-ipad" && process.env.PHOTON_LOCK_HELD_ipad === "1")) {
    return Promise.resolve(() => {});
  }
  const child = spawnLockSsh(host, lockName, label);
  child.stdin.on("error", () => {});
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    child.stdin.destroy();
    if (child.exitCode === null) child.kill("SIGTERM");
    delete process.env[envKey];
  };
  return new Promise((resolveLock, reject) => {
    let buf = "";
    let acquired = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      const lines = (buf + chunk).split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines.map((l) => l.replace(/\r$/, ""))) {
        if (line.startsWith("WAITING ")) {
          process.stderr.write(`[photon-lock:${lockName}] Queued behind active photon job (${line.slice(8)})...\n`);
        } else if (line === "ACQUIRED" && !acquired) {
          acquired = true;
          process.env[envKey] = "1";
          resolveLock(release);
        }
      }
    });
    child.on("close", () => {
      if (acquired) return;
      process.stderr.write(`[photon-lock:${lockName}] ERROR: Failed to acquire lock on photon.\n`);
      release();
      reject(new Error("Failed to acquire lock on photon"));
    });
  });
}

async function runCli(argv: readonly string[]): Promise<number> {
  const sep = argv.indexOf("--");
  const lockName = argv[0] ?? "";
  const label = argv[1] ?? "photon-job";
  const [cmd, ...cmdArgs] = sep >= 0 ? argv.slice(sep + 1) : [];
  if (!lockName || !cmd) {
    process.stderr.write("Usage: node scripts/lib/photon-lock.ts <name> <label> -- <cmd...>\n");
    return 2;
  }
  const envHost = process.env.DEPLOY_MAC_HOST;
  const host = envHost !== undefined && envHost.length > 0 ? envHost : "photon";
  const release = await acquirePhotonLock(host, label, lockName);
  try {
    const child = spawn(cmd, cmdArgs, { stdio: "inherit", env: process.env });
    const forward = (sig: NodeJS.Signals): void => {
      if (child.exitCode === null) child.kill(sig);
    };
    const sigs: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
    for (const s of sigs) process.on(s, forward);
    return await new Promise<number>((done) => {
      child.on("error", () => done(1));
      child.on("close", (code, sig) => {
        for (const s of sigs) process.off(s, forward);
        done(code ?? (sig ? 128 : 1));
      });
    });
  } finally {
    release();
  }
}

if (resolve(process.argv[1] ?? "") === import.meta.filename) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
