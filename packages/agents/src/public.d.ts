import type { Component, Snippet } from "svelte";
import type { HTMLAttributes } from "svelte/elements";
import type { createCopyStore } from "@context/dev-review";

export type CopyStore = ReturnType<typeof createCopyStore>;

export interface AgentThreadRef {
  readonly environmentId: string;
  readonly threadId: string;
}

export type AgentThreadStatus =
  | "approval"
  | "input"
  | "request"
  | "connecting"
  | "reconnecting"
  | "offline"
  | "preparing"
  | "working"
  | "waiting"
  | "limited"
  | "failed"
  | "plan_ready"
  | "done"
  | "idle";

export interface AgentQuestionPreview {
  readonly text: string;
  readonly extraCount: number;
}

export type AgentStatusRollupKind = "attention" | "failed" | "done" | "working";

export interface AgentStatusRollup {
  readonly kind: AgentStatusRollupKind;
  readonly count: number;
}

export interface AgentStatusVisual {
  readonly emphasis: "strong" | "receded";
}

export interface AgentThreadSummary {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly projectName: string;
  readonly machineLabel: string;
  readonly archived: boolean;
  readonly status?: AgentThreadStatus | undefined;
  readonly needsAttention?: boolean | undefined;
  readonly questionPreview?: AgentQuestionPreview | null | undefined;
  readonly workingStartedAt?: string | null | undefined;
  readonly completedAt?: string | null | undefined;
  readonly updatedAt?: string | undefined;
  readonly lastVisitedAt?: string | null | undefined;
  readonly pendingRequestId?: string | null | undefined;
  readonly isBackgroundWake?: boolean | undefined;
  readonly stopRequested?: boolean | undefined;
  readonly cwd?: string | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly branch?: string | null | undefined;
}

export interface AgentSidebarThreadSummary {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly status: AgentThreadStatus;
  readonly questionPreview?: AgentQuestionPreview | null | undefined;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly activityMs: number;
}

export interface AgentSidebarProjectSummary {
  readonly key: string;
  readonly environmentId: string;
  readonly projectId: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly activityMs: number;
  readonly threads: readonly AgentSidebarThreadSummary[];
  readonly archivedThreads: readonly AgentSidebarThreadSummary[];
}

export interface AgentSidebarMachineSummary {
  readonly environmentId: string;
  readonly label: string;
  readonly kind: "local" | "ssh" | "remote";
  readonly phase: string;
  readonly note: string | null;
  readonly activityMs: number;
  readonly projects: readonly AgentSidebarProjectSummary[];
}

export interface AgentTerminalSummary {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly terminalId: string;
  readonly title: string;
  readonly cwd: string;
  readonly worktreePath: string | null;
  readonly machineLabel: string;
  readonly status: "starting" | "running" | "exited" | "error";
  readonly hasRunningSubprocess: boolean;
}

export interface OpenTerminalRequest {
  readonly environmentId?: string | undefined;
  readonly threadId: string;
  readonly terminalId?: string | undefined;
  readonly cwd?: string | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly cols?: number | undefined;
  readonly rows?: number | undefined;
}

export interface OpenedTerminalHandle {
  readonly environmentId: string;
  readonly threadId: string;
  readonly terminalId: string;
  readonly cwd: string;
  readonly title: string;
}

export interface AgentDraftSeed {
  readonly text: string;
  readonly entryTitle?: string | undefined;
}

export interface AgentIssuesTarget {
  readonly tab?: "verify" | "ready" | "active" | "blocked" | "later" | "copy" | "all" | undefined;
  readonly issueId?: string | undefined;
}

export type AgentSurfaceIntent =
  | { readonly kind: "thread"; readonly environmentId: string; readonly threadId: string }
  | { readonly kind: "outliner" }
  | { readonly kind: "canvas" };

export interface AgentBuildInfo {
  readonly runningSha: string | null;
  readonly stagedSha: string | null;
  readonly subject?: string | undefined;
  readonly builtAt?: string | undefined;
}

export interface PaletteCheckState {
  readonly kind: "checkbox" | "radio";
  readonly checked: boolean;
  readonly mixed?: boolean | undefined;
}

export interface SurfacePaletteCommand {
  readonly kind: "command";
  readonly key: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly surface: string;
  readonly category?: string | undefined;
  readonly shortcut?: string | undefined;
  readonly keywords?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly disabledReason?: string | undefined;
  readonly check?: PaletteCheckState | null | undefined;
  readonly onSplit?: (() => void) | undefined;
  readonly run: () => void;
}

export interface PaletteDestination {
  readonly label: string;
  readonly dotClass?: string | undefined;
  readonly isCustom?: boolean | undefined;
}

export interface SurfacePaletteItem {
  readonly kind: "surface_item";
  readonly key: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly badge?: string | undefined;
  readonly shortcut?: string | undefined;
  readonly icon?: "board" | "match" | "globe" | "task" | "thread" | "plus" | "search" | "terminal" | undefined;
  readonly dotClass?: string | undefined;
  readonly priority?: "pin-top" | "fallback" | undefined;
  readonly usesDestination?: boolean | undefined;
  readonly isCurrent?: boolean | undefined;
  readonly keywords?: string | undefined;
  readonly onLockDestination?: (() => void) | undefined;
  readonly onSplit?: (() => void) | undefined;
  readonly run: () => void;
}

export type ExternalQuickItem = SurfacePaletteCommand | SurfacePaletteItem;

export interface PaletteDestinationHost {
  readonly getCurrent: () => PaletteDestination | null;
  readonly clear: () => void;
  readonly restore: () => void;
  readonly reset: () => void;
  readonly onAltEnter?:
    ((query: string, kind: "unassigned" | "new-task", selectedItem: ExternalQuickItem | null) => boolean) | undefined;
}

export interface SurfacePaletteProvider {
  readonly id: string;
  readonly label: string;
  readonly isActive: () => boolean;
  readonly getCommands?: ((query: string) => readonly SurfacePaletteCommand[]) | undefined;
  readonly getItems?: (() => readonly SurfacePaletteItem[]) | undefined;
  readonly getQueryItems?: ((query: string) => readonly SurfacePaletteItem[]) | undefined;
  readonly search?: ((query: string, signal: AbortSignal) => Promise<readonly SurfacePaletteItem[]>) | undefined;
}

export interface AgentsViewProps {
  embedded?: boolean | undefined;
  copyStore?: CopyStore | undefined;
  defaultSshPeers?: readonly string[] | undefined;
  issuesUrl?: string | undefined;
  buildCommit?: string | undefined;
  buildInfo?: AgentBuildInfo | null | undefined;
  initialThread?: AgentThreadRef | null | undefined;
  initialDraft?: AgentDraftSeed | null | undefined;
  initialIssues?: AgentIssuesTarget | null | undefined;
  initialOutliner?: number | null | undefined;
  initialCanvas?: number | null | undefined;
  initialBrowser?: number | null | undefined;
  initialExtensions?: number | null | undefined;
  sidebarNavExtra?: Snippet | undefined;
  sidebarBody?: Snippet | undefined;
  onFocusSidebarBody?: (() => void) | undefined;
  outliner?: Snippet<[{ active: boolean }]> | undefined;
  canvas?: Snippet<[{ active: boolean }]> | undefined;
  browserHeader?: Snippet | undefined;
  browser?: Snippet<[{ active: boolean; overlayBlocking: boolean }]> | undefined;
  extensionsHeader?: Snippet | undefined;
  extensions?: Snippet<[{ active: boolean }]> | undefined;
  stage?: Snippet<[{ overlayBlocking: boolean }]> | undefined;
  stageActive?: boolean | undefined;
  stageTransparent?: boolean | undefined;
  stageActiveSurface?: AgentSurfaceIntent | null | undefined;
  onOpenSurface?: ((intent: AgentSurfaceIntent) => void) | undefined;
  paletteProviders?: readonly SurfacePaletteProvider[] | undefined;
  paletteDestination?: PaletteDestinationHost | undefined;
  hiddenThreadKeys?: ReadonlySet<string> | undefined;
  onMruStep?: ((delta: -1 | 1) => boolean) | undefined;
  onSplitThread?: ((environmentId: string, threadId: string) => void) | undefined;
  onCaptureScreenshot?: (() => Promise<{ bytes: Uint8Array; ext: string } | null>) | undefined;
  onThreadCreated?: ((environmentId: string, threadId: string) => void) | undefined;
  onRestartToUpdate?: (() => void) | undefined;
  onExit?: (() => void) | undefined;
  fetchLinkTitle?: ((url: string) => Promise<string | null>) | undefined;
  fetchLinkIcon?: ((url: string) => Promise<string | null>) | undefined;
}

export const agentsLayout: {
  readonly sidebarVisible: boolean;
  toggleSidebar(): void;
};

export const mruStore: {
  readonly mode: "closed" | "mru" | "quick";
  openQuick(): void;
  toggleQuick(): void;
  close(): void;
};

export interface AgentThreadPaneProps {
  environmentId: string;
  threadId: string;
  paneActive?: boolean | undefined;
  showTopbar?: boolean | undefined;
}

export interface AgentTerminalPaneProps {
  environmentId: string;
  threadId: string;
  terminalId: string;
  cwd?: string | undefined;
  worktreePath?: string | null | undefined;
  paneActive?: boolean | undefined;
  showTopbar?: boolean | undefined;
  onOpenUrl?: ((url: string) => void) | undefined;
  onClose?: (() => void) | undefined;
}

export const agentsRoute: {
  readonly current: {
    readonly view: string;
    readonly environmentId?: string | null | undefined;
    readonly threadId?: string | undefined;
  };
  openThread(environmentId: string, threadId: string): void;
  openProviders(environmentId?: string): void;
  openBrowser(): void;
  openExtensions(): void;
};

export interface AgentMachineSummary {
  readonly id: string;
  readonly label: string;
  readonly kind: "local" | "ssh" | "remote";
  readonly address: string | null;
}

export type PaletteDialogProps = HTMLAttributes<HTMLDivElement> & {
  selectedIndex: number;
  backdropClass?: string | undefined;
  surfaceClass?: string | undefined;
  headerClass?: string | undefined;
  listRole?: string | undefined;
  surfaceRole?: string | undefined;
  surfaceAriaLabel?: string | undefined;
  onDialogEl?: ((el: HTMLElement | undefined) => void) | undefined;
  onClose: () => void;
  header: Snippet;
  children: Snippet;
  footer: Snippet;
};

export type AgentNotificationScope = "current_task" | "all" | "off";
export type AgentNotificationKind = "input" | "approval" | "done" | "failed";

export interface AgentDesktopNotification {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly body: string;
  readonly kind: AgentNotificationKind;
}

export interface NotificationCheckContext {
  readonly scope: AgentNotificationScope;
  readonly currentTaskThreadKeys: ReadonlySet<string> | null;
  readonly focusedThreadKey: string | null;
  readonly windowFocused: boolean;
  readonly bodies: {
    readonly done: string;
    readonly approval: string;
    readonly input: string;
    readonly failed: string;
  };
}

export const notificationPrefs: {
  readonly scope: AgentNotificationScope;
  setScope(next: AgentNotificationScope): void;
};

export function createAgentNotificationTracker(): {
  observe(threads: readonly AgentThreadSummary[], ctx: NotificationCheckContext): readonly AgentDesktopNotification[];
  reset(): void;
};

export function seedLocalVisitBaselines(threads: readonly AgentThreadSummary[]): void;

export const AgentsView: Component<AgentsViewProps>;
export const PaletteDialog: Component<PaletteDialogProps>;
export const AgentStatusDot: Component<{ status: string; class?: string }>;
export const AgentThreadPane: Component<AgentThreadPaneProps>;
export const AgentTerminalPane: Component<AgentTerminalPaneProps>;
export function agentStatusVisual(status: AgentThreadStatus): AgentStatusVisual;
export function rollupAgentStatuses(statuses: readonly AgentThreadStatus[]): AgentStatusRollup | null;
export function agentsEnvironmentId(): string | null;
export function agentsMachines(): readonly AgentMachineSummary[];
export function agentSidebarSections(): readonly AgentSidebarMachineSummary[];
export function agentThreadSummaries(): readonly AgentThreadSummary[];
export function archiveAgentThread(environmentId: string, threadId: string): Promise<void>;
export function unarchiveAgentThread(environmentId: string, threadId: string): Promise<void>;
export function renameAgentThread(environmentId: string, threadId: string, title: string): Promise<void>;
export function agentTerminalSummaries(): readonly AgentTerminalSummary[];
export function defaultTerminalCwd(envId: string, preferredThreadId?: string): string;
export function terminalSummaryKey(environmentId: string, threadId: string, terminalId: string): string;
export function openTerminalSession(req: OpenTerminalRequest): Promise<OpenedTerminalHandle | null>;
export type AgentUsageLimitPace = "ahead" | "on" | "under";
export type AgentUsageLimitTone = "neutral" | "warn" | "critical";

export interface AgentUsageLimitWindow {
  readonly id: string;
  readonly kind: "session" | "weekly" | "monthly" | "other";
  readonly label: string;
  readonly remainingPercent: number;
  readonly paceRemainingPercent: number | null;
  readonly pace: AgentUsageLimitPace | null;
  readonly resetsAt?: string;
}

export interface AgentUsageLimitPlan {
  readonly id: string;
  readonly driver: string;
  readonly label: string;
  readonly primaryWindow: AgentUsageLimitWindow;
  readonly windows: readonly AgentUsageLimitWindow[];
  readonly tone: AgentUsageLimitTone;
  readonly resetCreditsCount: number;
  readonly resetCreditsLabel?: string;
  readonly resetCreditsNextExpiresAt?: string;
  readonly sourceLabel?: string;
  readonly environmentId?: string;
  readonly accountCount: number;
  readonly checkedAt?: string;
}

export function agentUsageLimits(now?: number): readonly AgentUsageLimitPlan[];
export function refreshAgentUsageLimits(): Promise<void>;

export function closeTerminalSession(
  environmentId: string,
  input: { readonly threadId: string; readonly terminalId?: string; readonly deleteHistory?: boolean },
): Promise<void>;
