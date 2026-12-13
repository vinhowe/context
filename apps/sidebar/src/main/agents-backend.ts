// Main-process T3 agents backend (consumed by the primary Context window): attaches to (or spawns
// detached) a persistent pinned local `t3` server sharing `~/.t3` so sessions survive frontend
// restarts, runs T3's SSH tunnel gateway for remote peers (e.g. neutron), persists the connection
// catalog in userData (safeStorage-encrypted when available), and serves preload's
// `window.desktopBridge` over IPC.
import { createRequire } from "node:module";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { ipcMain, safeStorage } from "electron";
import {
  createAgentsDesktopBackend,
  type AgentsDesktopBackend,
  type AgentsPasswordPromptRequest,
} from "@context/agents/desktop";
import type { DesktopBridgeRequests } from "$shared/ipc";
import { startAgentsWakeupMonitor, type AgentsConnectionWakeupEvent } from "./agents-wakeup.js";
import { registerIpcHandlers, type IpcHandlerMap } from "./ipc.js";

const nodeRequire = createRequire(import.meta.url);

export interface AgentsBackendOptions {
  readonly userData: string;
  readonly enabled: boolean;
  readonly onPasswordPrompt: (request: AgentsPasswordPromptRequest) => void;
  readonly onPasswordPromptSettled: (requestId: string) => void;
  readonly onConnectionWakeup?: (event: AgentsConnectionWakeupEvent) => void;
}

class CatalogStore {
  private readonly encFile: string;
  private readonly plainFile: string;

  constructor(userData: string) {
    this.encFile = join(userData, "agents-catalog.enc");
    this.plainFile = join(userData, "agents-catalog.json");
  }

  private quarantineEnc(): void {
    try {
      if (existsSync(this.encFile)) {
        renameSync(this.encFile, `${this.encFile}.unreadable`);
      }
    } catch {
      // Best effort: next write will still replace encFile.
    }
  }

  async read(): Promise<string | null> {
    if ((await safeStorage.isAsyncEncryptionAvailable()) && existsSync(this.encFile)) {
      try {
        const { result } = await safeStorage.decryptStringAsync(readFileSync(this.encFile));
        return result;
      } catch (e) {
        console.warn("[agents] unreadable connection catalog (re-signed app?); quarantining:", e);
        this.quarantineEnc();
      }
    }
    try {
      if (existsSync(this.plainFile)) return readFileSync(this.plainFile, "utf8");
    } catch (e) {
      console.warn("[agents] failed to read plaintext connection catalog:", e);
    }
    return null;
  }

  async write(raw: string): Promise<boolean> {
    try {
      if (await safeStorage.isAsyncEncryptionAvailable()) {
        writeFileSync(this.encFile, await safeStorage.encryptStringAsync(raw), { mode: 0o600 });
        return true;
      }
      writeFileSync(this.plainFile, raw, { encoding: "utf8", mode: 0o600 });
      chmodSync(this.plainFile, 0o600);
      return true;
    } catch (e) {
      console.warn("[agents] failed to persist connection catalog:", e);
      return false;
    }
  }
}

function resolveT3LauncherPath(): string {
  const pkgPath = nodeRequire.resolve("t3/package.json");
  return join(dirname(pkgPath), "bin", "t3.mjs");
}

export class AgentsBackend {
  private readonly backend: AgentsDesktopBackend | null;
  private readonly catalog: CatalogStore;
  private readonly onConnectionWakeup: ((event: AgentsConnectionWakeupEvent) => void) | undefined;
  private stopWakeupMonitor: (() => void) | null = null;

  constructor(options: AgentsBackendOptions) {
    this.catalog = new CatalogStore(options.userData);
    this.onConnectionWakeup = options.onConnectionWakeup;
    this.backend = options.enabled
      ? createAgentsDesktopBackend({
          t3LauncherPath: resolveT3LauncherPath(),
          t3Home: join(homedir(), ".t3"),
          runtimeHome: join(homedir(), ".t3"),
          launcherIdPath: join(options.userData, "agents-launcher-id"),
          log: (line) => console.log(line),
          onPasswordPrompt: options.onPasswordPrompt,
          onPasswordPromptSettled: options.onPasswordPromptSettled,
        })
      : null;
    this.registerIpc();
  }

  start(): void {
    if (!this.backend) return;
    if (this.onConnectionWakeup && !this.stopWakeupMonitor) {
      this.stopWakeupMonitor = startAgentsWakeupMonitor({ onWakeup: this.onConnectionWakeup });
    }
    void this.backend.start().catch((err: unknown) => {
      console.warn("[agents] local T3 server failed to start:", err);
    });
  }

  stop(): Promise<void> {
    this.stopWakeupMonitor?.();
    this.stopWakeupMonitor = null;
    return this.backend ? this.backend.stop() : Promise.resolve();
  }

  private requireBackend(): AgentsDesktopBackend {
    if (!this.backend) throw new Error("Agents backend is disabled.");
    return this.backend;
  }

  private registerIpc(): void {
    ipcMain.on("agents-bridge:local-bootstraps", (e) => {
      e.returnValue = this.backend ? this.backend.getLocalEnvironmentBootstraps() : [];
    });
    const handlers: IpcHandlerMap<DesktopBridgeRequests> = {
      "agents-bridge:local-token": () => this.requireBackend().getLocalEnvironmentBearerToken(),
      "agents-bridge:catalog-get": () => this.catalog.read(),
      "agents-bridge:catalog-set": (raw) => (typeof raw === "string" ? this.catalog.write(raw) : false),
      "agents-bridge:ssh-discover": () => this.requireBackend().discoverSshHosts(),
      "agents-bridge:ssh-resolve": (alias) => {
        if (typeof alias !== "string") throw new Error("SSH alias must be a string.");
        return this.requireBackend().resolveSshHost(alias);
      },
      "agents-bridge:ssh-ensure": (target, opts) => {
        const issuePairingToken =
          typeof opts === "object" &&
          opts !== null &&
          "issuePairingToken" in opts &&
          typeof opts.issuePairingToken === "boolean"
            ? opts.issuePairingToken
            : undefined;
        return this.requireBackend().ensureSshEnvironment(
          target,
          issuePairingToken === undefined ? undefined : { issuePairingToken },
        );
      },
      "agents-bridge:ssh-disconnect": (target) => this.requireBackend().disconnectSshEnvironment(target),
      "agents-bridge:ssh-descriptor": (httpBaseUrl) => {
        if (typeof httpBaseUrl !== "string") throw new Error("httpBaseUrl must be a string.");
        return this.requireBackend().fetchSshEnvironmentDescriptor(httpBaseUrl);
      },
      "agents-bridge:ssh-bootstrap": (httpBaseUrl, credential) => {
        if (typeof httpBaseUrl !== "string" || typeof credential !== "string") {
          throw new Error("httpBaseUrl and credential must be strings.");
        }
        return this.requireBackend().bootstrapSshBearerSession(httpBaseUrl, credential);
      },
      "agents-bridge:ssh-session": (httpBaseUrl, bearerToken) => {
        if (typeof httpBaseUrl !== "string" || typeof bearerToken !== "string") {
          throw new Error("httpBaseUrl and bearerToken must be strings.");
        }
        return this.requireBackend().fetchSshSessionState(httpBaseUrl, bearerToken);
      },
      "agents-bridge:ssh-prompt-resolve": (requestId, password) => {
        if (typeof requestId !== "string") return;
        this.backend?.resolveSshPasswordPrompt(requestId, typeof password === "string" ? password : null);
      },
    };
    registerIpcHandlers<DesktopBridgeRequests>(handlers);
  }
}
