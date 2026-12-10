import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderAuthState,
  type ProviderInstallState,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  buildProviderInstanceUpsert,
  deriveAuthViewState,
  installActionKind,
  installStatusText,
  isSafeExternalUrl,
  orderSetupProviders,
  providerStatusSummary,
  readAntigravityConfig,
  readBinaryPath,
} from "./providerSetup";

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("antigravity"),
    driver: ProviderDriverKind.make("antigravity"),
    displayName: "Antigravity",
    enabled: true,
    installed: true,
    version: "1.5.1",
    status: "ready",
    auth: { status: "authenticated", email: "user@example.com", canLogout: true },
    checkedAt: "2026-12-09T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    setup: { canAuthenticate: true, canInstall: true },
    ...overrides,
  };
}

function makeInstall(overrides: Partial<ProviderInstallState> = {}): ProviderInstallState {
  return {
    driver: ProviderDriverKind.make("antigravity"),
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: 120_000_000,
    version: "1.5.1",
    installedVersion: null,
    canRemove: false,
    message: null,
    ...overrides,
  };
}

function makeAuth(overrides: Partial<ProviderAuthState> = {}): ProviderAuthState {
  return {
    instanceId: ProviderInstanceId.make("antigravity"),
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    ...overrides,
  };
}

describe("orderSetupProviders", () => {
  it("places enabled providers first, then primary drivers before others", () => {
    const cursor = makeProvider({
      instanceId: ProviderInstanceId.make("cursor"),
      driver: ProviderDriverKind.make("cursor"),
      displayName: "Cursor",
      enabled: false,
    });
    const agy = makeProvider({ enabled: false });
    const codex = makeProvider({
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Codex",
      enabled: true,
    });
    const claude = makeProvider({
      instanceId: ProviderInstanceId.make("claudeAgent"),
      driver: ProviderDriverKind.make("claudeAgent"),
      displayName: "Claude",
      enabled: true,
    });

    const ordered = orderSetupProviders([cursor, codex, agy, claude]).map((p) => p.instanceId);
    expect(ordered).toEqual(["claudeAgent", "codex", "antigravity", "cursor"]);
  });
});

describe("providerStatusSummary", () => {
  it("reports disabled, installing, signing-in, not-installed, unauthenticated, and ready states", () => {
    expect(providerStatusSummary(makeProvider({ enabled: false }), null, null).label.copy).toBe(
      "agents.providers.status_disabled",
    );
    expect(
      providerStatusSummary(makeProvider(), makeInstall({ phase: "downloading", operationId: "op-1" }), null).label
        .copy,
    ).toBe("agents.providers.status_installing");
    expect(providerStatusSummary(makeProvider(), null, makeAuth({ phase: "waiting" })).label.copy).toBe(
      "agents.providers.status_signing_in",
    );
    expect(providerStatusSummary(makeProvider({ installed: false }), null, null).label.copy).toBe(
      "agents.providers.status_not_installed",
    );
    expect(
      providerStatusSummary(makeProvider({ auth: { status: "unauthenticated" }, status: "warning" }), null, null).label
        .copy,
    ).toBe("agents.providers.status_sign_in_needed");
    expect(providerStatusSummary(makeProvider(), null, null)).toMatchObject({ tone: "ready" });
  });
});

describe("install helpers", () => {
  it("selects install, cancel, update, reinstall, and retry actions", () => {
    const uninstalled = makeProvider({ installed: false });
    expect(installActionKind(uninstalled, makeInstall(), false)).toBe("install");
    expect(installActionKind(uninstalled, makeInstall({ phase: "downloading", operationId: "op-1" }), false)).toBe(
      "cancel",
    );
    expect(installActionKind(uninstalled, makeInstall({ phase: "failed" }), false)).toBe("retry");
    expect(installActionKind(makeProvider(), makeInstall({ version: "1.6.0", installedVersion: "1.5.1" }), false)).toBe(
      "update",
    );
    expect(installActionKind(makeProvider(), makeInstall({ version: "1.5.1", installedVersion: "1.5.1" }), false)).toBe(
      "reinstall",
    );
    expect(
      installActionKind(makeProvider({ setup: { canAuthenticate: true, canInstall: false } }), makeInstall(), false),
    ).toBeNull();
  });

  it("formats download progress and installed versions", () => {
    expect(
      installStatusText(
        makeProvider({ installed: false }),
        makeInstall({ phase: "downloading", downloadedBytes: 12_500_000, totalBytes: 50_000_000 }),
        false,
      ),
    ).toEqual({
      copy: "agents.providers.install_downloading",
      params: { downloaded: "12.5", total: "50.0" },
    });
    expect(installStatusText(makeProvider(), makeInstall({ installedVersion: "1.5.1" }), false)).toEqual({
      copy: "agents.providers.install_installed_version",
      params: { version: "1.5.1" },
    });
  });
});

describe("deriveAuthViewState", () => {
  it("exposes Antigravity remote code-login URL and credentials interaction", () => {
    const provider = makeProvider({ auth: { status: "unauthenticated" }, status: "warning" });
    const auth = makeAuth({
      phase: "waiting",
      flowId: "flow-1",
      authorizationUrl: "https://accounts.google.com/o/oauth2/auth?state=abc",
      interaction: {
        type: "credentials",
        id: "flow-1",
        fields: [{ name: "code", label: "Code from the Antigravity page", secret: false }],
      },
    });
    const state = deriveAuthViewState(provider, auth);
    expect(state.active).toBe(true);
    expect(state.signedIn).toBe(false);
    expect(state.url).toBe("https://accounts.google.com/o/oauth2/auth?state=abc");
    expect(state.interaction?.type).toBe("credentials");
    expect(state.acceptsCallback).toBe(false);
    expect(state.description.copy).toBe("agents.providers.auth_wait_code");
  });

  it("enables callback URL paste for loopback browser auth", () => {
    const provider = makeProvider({ auth: { status: "unauthenticated" }, status: "warning" });
    const auth = makeAuth({
      phase: "waiting",
      flowId: "flow-2",
      authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=xyz",
      interaction: {
        type: "browser",
        id: "flow-2",
        url: "https://accounts.google.com/o/oauth2/v2/auth?state=xyz",
        requiresConsent: false,
        acceptsCallback: true,
      },
    });
    const state = deriveAuthViewState(provider, auth);
    expect(state.acceptsCallback).toBe(true);
    expect(state.url).toBe("https://accounts.google.com/o/oauth2/v2/auth?state=xyz");
  });
});

describe("config helpers", () => {
  it("reads binaryPath and Antigravity auth config safely", () => {
    expect(readBinaryPath({ binaryPath: " /usr/local/bin/agy " })).toBe("/usr/local/bin/agy");
    expect(readBinaryPath(null)).toBe("");
    expect(
      readAntigravityConfig({
        authMethod: "gemini-api-key",
        binaryPath: "/opt/agy",
        gcpProject: "demo",
        gcpLocation: "us-central1",
      }),
    ).toEqual({
      authMethod: "gemini-api-key",
      binaryPath: "/opt/agy",
      gcpProject: "demo",
      gcpLocation: "us-central1",
    });
    expect(readAntigravityConfig({ authMethod: "invalid" }).authMethod).toBe("oauth-personal");
  });

  it("builds upsert mutations while preserving existing config fields", () => {
    const provider = makeProvider({ enabled: false });
    const existing = {
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Work Antigravity",
      enabled: false,
      config: { authMethod: "oauth-personal", binaryPath: "/opt/agy" },
    };
    expect(buildProviderInstanceUpsert(provider, existing, { enabled: true })).toEqual({
      driver: "antigravity",
      displayName: "Work Antigravity",
      enabled: true,
      config: { authMethod: "oauth-personal", binaryPath: "/opt/agy" },
    });
    expect(
      buildProviderInstanceUpsert(provider, existing, {
        config: { authMethod: "gemini-api-key", binaryPath: "" },
      }),
    ).toEqual({
      driver: "antigravity",
      displayName: "Work Antigravity",
      enabled: false,
      config: { authMethod: "gemini-api-key", binaryPath: "" },
    });
  });

  it("only allows http and https external URLs", () => {
    expect(isSafeExternalUrl("https://accounts.google.com/o/oauth2/auth")).toBe(true);
    expect(isSafeExternalUrl("http://127.0.0.1:3773")).toBe(true);
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeExternalUrl(null)).toBe(false);
  });
});
