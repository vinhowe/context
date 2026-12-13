export { default as AgentsView } from "./AgentsView.svelte";
export { default as MainTopbar } from "./components/MainTopbar.svelte";
export { default as PaletteDialog } from "./components/PaletteDialog.svelte";
export { default as QuickSwitcherRow } from "./components/SwitcherRow.svelte";
export { default as AgentStatusDot } from "./components/StatusDot.svelte";
export { default as AgentThreadActions } from "./components/ThreadActions.svelte";
export { default as AgentThreadPane } from "./components/Thread.svelte";
export { default as AgentTerminalActions } from "./components/TerminalActions.svelte";
export { default as AgentTerminalPane } from "./components/TerminalPane.svelte";
export { layout as agentsLayout } from "./lib/layout.svelte";
export { environmentId as agentsEnvironmentId, machines as agentsMachines } from "./lib/machines";
export { mruStore } from "./lib/mru.svelte";
export { route as agentsRoute } from "./lib/route.svelte";
export { archiveAgentThread, renameAgentThread, unarchiveAgentThread } from "./lib/t3";
export {
  agentStatusVisual,
  rollupAgentStatuses,
  type AgentQuestionPreview,
  type AgentStatusRollup,
  type AgentStatusRollupKind,
  type AgentStatusVisual,
  type AgentThreadStatus,
} from "./lib/threadStatus";
export { notificationPrefs, type AgentNotificationScope } from "./lib/notificationPrefs.svelte";
export {
  createAgentNotificationTracker,
  type AgentDesktopNotification,
  type AgentNotificationKind,
  type NotificationCheckContext,
} from "./lib/threadNotifications";
export { seedLocalVisitBaselines } from "./lib/threadVisits.svelte";
export {
  agentTerminalSummaries,
  closeTerminalSession,
  defaultTerminalCwd,
  openTerminalSession,
  terminalSummaryKey,
  type AgentTerminalSummary,
  type OpenedTerminalHandle,
  type OpenTerminalRequest,
} from "./lib/t3Terminal";
export {
  agentSidebarSections,
  agentThreadSummaries,
  agentUnlistedThreadKeys,
  type AgentSidebarMachineSummary,
  type AgentSidebarProjectSummary,
  type AgentSidebarThreadSummary,
  type AgentThreadSummary,
} from "./lib/threadSummaries";
export type {
  ExternalQuickItem,
  PaletteCheckState,
  PaletteDestination,
  PaletteDestinationHost,
  SurfacePaletteCommand,
  SurfacePaletteItem,
  SurfacePaletteProvider,
} from "./lib/palette-provider";
export {
  agentUsageLimits,
  refreshAgentUsageLimits,
  type AgentUsageLimitPace,
  type AgentUsageLimitPlan,
  type AgentUsageLimitTone,
  type AgentUsageLimitWindow,
} from "./lib/usageLimits";
export type {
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
  AgentDraftSeed,
  AgentIssuesTarget,
  AgentSurfaceIntent,
  AgentThreadRef,
  NewThreadChoice,
} from "./lib/types";
