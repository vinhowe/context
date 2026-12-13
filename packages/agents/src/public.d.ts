import type { Component, Snippet } from "svelte";
import type { HTMLAttributes } from "svelte/elements";
import type { createCopyStore } from "@context/dev-review";
import type {
  AgentBuildInfo,
  AgentDraftSeed,
  AgentIssuesTarget,
  ExternalQuickItem,
  NewThreadChoice,
  NewThreadOptionSelection,
  PaletteCheckState,
  PaletteDestination,
  PaletteDestinationHost,
  SurfacePaletteCommand,
  SurfacePaletteItem,
  SurfacePaletteProvider,
} from "./lib/public-contracts";

import type {
  QuickSwitcherFocusRequest,
  QuickSwitcherOverlayBridge,
  QuickSwitcherOverlayDestination,
  QuickSwitcherOverlayEvent,
  QuickSwitcherOverlayKey,
  QuickSwitcherOverlayRow,
  QuickSwitcherOverlaySnapshot,
  SerializedQuickItem,
} from "./lib/quickSwitcherOverlay";

export type {
  AgentBuildInfo,
  AgentDraftSeed,
  AgentIssuesTarget,
  ExternalQuickItem,
  NewThreadChoice,
  NewThreadOptionSelection,
  PaletteCheckState,
  PaletteDestination,
  PaletteDestinationHost,
  QuickSwitcherFocusRequest,
  QuickSwitcherOverlayBridge,
  QuickSwitcherOverlayDestination,
  QuickSwitcherOverlayEvent,
  QuickSwitcherOverlayKey,
  QuickSwitcherOverlayRow,
  QuickSwitcherOverlaySnapshot,
  SerializedQuickItem,
  SurfacePaletteCommand,
  SurfacePaletteItem,
  SurfacePaletteProvider,
};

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

export type AgentStatusRollupKind = "attention" | "failed" | "done";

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
  readonly projectId?: string | undefined;
  readonly modelSelection?:
    | {
        readonly instanceId: string;
        readonly model: string;
        readonly options?: readonly NewThreadOptionSelection[] | undefined;
      }
    | undefined;
  readonly runtimeMode?: string | undefined;
  readonly interactionMode?: string | undefined;
  readonly parentThreadId?: string | null | undefined;
  readonly rootThreadId?: string | null | undefined;
  readonly delegatedFrom?: { readonly environmentId: string; readonly threadId: string } | null | undefined;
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

export type AgentSurfaceIntent =
  | { readonly kind: "thread"; readonly environmentId: string; readonly threadId: string }
  | { readonly kind: "outliner" }
  | { readonly kind: "canvas" };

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
  stageActiveSurface?: AgentSurfaceIntent | null | undefined;
  onOpenSurface?: ((intent: AgentSurfaceIntent) => void) | undefined;
  paletteProviders?: readonly SurfacePaletteProvider[] | undefined;
  paletteDestination?: PaletteDestinationHost | undefined;
  quickSwitcherOverlay?: QuickSwitcherOverlayBridge | undefined;
  hiddenThreadKeys?: ReadonlySet<string> | undefined;
  onMruStep?: ((delta: -1 | 1) => boolean) | undefined;
  onSplitThread?: ((environmentId: string, threadId: string) => void) | undefined;
  onCaptureScreenshot?: (() => Promise<{ bytes: Uint8Array; ext: string } | null>) | undefined;
  onThreadCreated?: ((environmentId: string, threadId: string) => void) | undefined;
  newThreadDefaults?: Partial<NewThreadChoice> | null | undefined;
  onNewThreadChoice?: ((choice: NewThreadChoice) => void) | undefined;
  onRestartToUpdate?: (() => void) | undefined;
  onExit?: (() => void) | undefined;
  fetchLinkTitle?: ((url: string) => Promise<string | null>) | undefined;
  fetchLinkIcon?: ((url: string) => Promise<string | null>) | undefined;
}

export const agentsLayout: {
  readonly sidebarVisible: boolean;
  readonly mainHasLeadingChrome: boolean;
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
  onArchived?: (() => void) | undefined;
}

export interface AgentThreadActionsProps {
  environmentId: string;
  threadId: string;
  compact?: boolean | undefined;
  onArchived?: (() => void) | undefined;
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

export interface AgentTerminalActionsProps {
  environmentId: string;
  threadId: string;
  terminalId: string;
  cwd?: string | undefined;
  worktreePath?: string | null | undefined;
  compact?: boolean | undefined;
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

export interface MainTopbarProps {
  class?: string | undefined;
  leadingPadding?: string | undefined;
  trailingPadding?: string | undefined;
  children?: Snippet | undefined;
}

export const AgentsView: Component<AgentsViewProps>;
export const MainTopbar: Component<MainTopbarProps>;
export const PaletteDialog: Component<PaletteDialogProps>;
export const QuickSwitcherRow: Component<{
  target: SerializedQuickItem;
  positions?: readonly number[];
  isCurrent?: boolean;
}>;
export const AgentStatusDot: Component<{ status: string; class?: string }>;
export const AgentThreadActions: Component<AgentThreadActionsProps>;
export const AgentThreadPane: Component<AgentThreadPaneProps>;
export const AgentTerminalActions: Component<AgentTerminalActionsProps>;
export const AgentTerminalPane: Component<AgentTerminalPaneProps, { focus(): void }>;
export function agentStatusVisual(status: AgentThreadStatus): AgentStatusVisual;
export function rollupAgentStatuses(statuses: readonly AgentThreadStatus[]): AgentStatusRollup | null;
export function agentsEnvironmentId(): string | null;
export function agentsMachines(): readonly AgentMachineSummary[];
export function agentSidebarSections(): readonly AgentSidebarMachineSummary[];
export function agentThreadSummaries(): readonly AgentThreadSummary[];
export function agentUnlistedThreadKeys(): ReadonlySet<string>;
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
