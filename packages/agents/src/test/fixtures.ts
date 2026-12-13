import type { Issue } from "@context/issues/core";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type EnvironmentId,
  type ProjectId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import type { Machine } from "../lib/machines";
import type { Project, ThreadShell } from "../lib/t3";

export const envId = (value: string): EnvironmentId => value as EnvironmentId;
export const threadId = (value: string): ThreadId => value as ThreadId;
export const projectId = (value: string): ProjectId => value as ProjectId;
export const ts = (ms: number): DateTime.Utc => DateTime.makeUnsafe(ms);

const optTs = (ms?: number | null): DateTime.Utc | null => (ms ? ts(ms) : null);

export function makeIssue(
  idOrOverrides: string | (Partial<Issue> & { readonly id: string }),
  overrides: Partial<Issue> = {},
): Issue {
  const merged = typeof idOrOverrides === "string" ? { id: idOrOverrides, ...overrides } : idOrOverrides;
  return {
    title: `Issue ${merged.id}`,
    status: "open",
    tags: [],
    blockedBy: [],
    attachments: [],
    notes: [],
    createdAt: "2026-11-28T00:00:00.000Z",
    updatedAt: "2026-11-28T00:00:00.000Z",
    createdBy: "vin",
    device: "agents-ui",
    ...merged,
  };
}

export interface MemoryStorage extends Storage {
  readonly data: Record<string, string>;
}

export function makeMemoryStorage(initial: Record<string, string> = {}): MemoryStorage {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    get length() {
      return Object.keys(data).length;
    },
    clear: () => {
      for (const k of Object.keys(data)) delete data[k];
    },
    getItem: (k: string) => (k in data ? (data[k] ?? null) : null),
    key: (index: number) => Object.keys(data)[index] ?? null,
    removeItem: (k: string) => {
      delete data[k];
    },
    setItem: (k: string, value: string) => {
      data[k] = value;
    },
  };
}

export interface TestKeyInput {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
  readonly repeat: boolean;
  readonly keyCode?: number | undefined;
}

export const press = (key: string, mods: Partial<TestKeyInput> = {}): TestKeyInput => ({
  key,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  shiftKey: false,
  isComposing: false,
  repeat: false,
  ...mods,
});

export function makeProject(id: string, archivedAt: DateTime.Utc | null = null): Project {
  return {
    id: projectId(id),
    title: id,
    workspaceRoot: `/repo/${id}`,
    archivedAt,
  } as unknown as Project;
}

export interface TestThreadOpts {
  readonly title?: string;
  readonly status?: string;
  readonly branch?: string | null;
  readonly activeMs?: number;
  readonly startedMs?: number;
  readonly userAuthoredMs?: number;
  readonly userMs?: number;
  readonly visibleMsgMs?: number;
  readonly createdMs?: number;
  readonly pinnedMs?: number;
  readonly pinOrderKey?: string;
  readonly archivedMs?: number | null;
  readonly updatedMs?: number;
  readonly lineage?: {
    readonly rootThreadId?: ThreadId;
    readonly parentThreadId?: ThreadId | null;
    readonly relationshipToParent?: "fork" | "subagent" | null;
    readonly sideChat?: boolean;
    readonly workflowStep?: boolean;
  };
  readonly delegatedFrom?: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly title: string;
  } | null;
}

export function makeThread(id: string, projId: string, opts: TestThreadOpts = {}): ThreadShell {
  const tid = threadId(id);
  return {
    id: tid,
    projectId: projectId(projId),
    title: opts.title ?? `Thread ${id}`,
    status: opts.status ?? "idle",
    branch: opts.branch ?? null,
    lineage: {
      rootThreadId: opts.lineage?.rootThreadId ?? tid,
      parentThreadId: opts.lineage?.parentThreadId ?? null,
      relationshipToParent: opts.lineage?.relationshipToParent ?? null,
      ...(opts.lineage?.sideChat !== undefined ? { sideChat: opts.lineage.sideChat } : {}),
      ...(opts.lineage?.workflowStep !== undefined ? { workflowStep: opts.lineage.workflowStep } : {}),
    },
    delegatedFrom: opts.delegatedFrom ?? null,
    latestUserAuthoredMessageAt: optTs(opts.userAuthoredMs),
    latestUserMessageAt: optTs(opts.userMs),
    latestRunRequestedAt: optTs(opts.activeMs),
    latestRunStartedAt: optTs(opts.startedMs),
    latestVisibleMessage: opts.visibleMsgMs ? { updatedAt: ts(opts.visibleMsgMs) } : null,
    createdAt: opts.createdMs ? ts(opts.createdMs) : undefined,
    pinnedAt: optTs(opts.pinnedMs),
    pinOrderKey: opts.pinOrderKey ?? null,
    archivedAt: optTs(opts.archivedMs),
    updatedAt: ts(opts.updatedMs ?? 1000),
  } as unknown as ThreadShell;
}

export function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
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

export const makeMachine = (overrides: Partial<Machine> & Pick<Machine, "id" | "label" | "kind">): Machine => ({
  address: null,
  ...overrides,
});
