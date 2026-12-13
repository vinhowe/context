import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { Snippet } from "svelte";
import type { CopyStore } from "./copy";
import type { BuildInfo } from "./issues.svelte";
import type {
  AgentDraftSeed,
  AgentIssuesTarget,
  NewThreadChoice,
  PaletteDestinationHost,
  SurfacePaletteProvider,
} from "./public-contracts";
import type { QuickSwitcherOverlayBridge } from "./quickSwitcherOverlay";

export type { AgentDraftSeed, AgentIssuesTarget, NewThreadChoice };

export interface AgentThreadRef {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export type AgentSurfaceIntent =
  | { readonly kind: "thread"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | { readonly kind: "outliner" }
  | { readonly kind: "canvas" };

export interface AgentsViewProps {
  embedded?: boolean | undefined;
  copyStore?: CopyStore | undefined;
  defaultSshPeers?: readonly string[] | undefined;
  issuesUrl?: string | undefined;
  buildCommit?: string | undefined;
  buildInfo?: BuildInfo | null | undefined;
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
  onSplitThread?: ((environmentId: EnvironmentId, threadId: ThreadId) => void) | undefined;
  onCaptureScreenshot?: (() => Promise<{ bytes: Uint8Array; ext: string } | null>) | undefined;
  onThreadCreated?: ((environmentId: EnvironmentId, threadId: ThreadId) => void) | undefined;
  newThreadDefaults?: Partial<NewThreadChoice> | null | undefined;
  onNewThreadChoice?: ((choice: NewThreadChoice) => void) | undefined;
  onRestartToUpdate?: (() => void) | undefined;
  onExit?: (() => void) | undefined;
  fetchLinkTitle?: ((url: string) => Promise<string | null>) | undefined;
  fetchLinkIcon?: ((url: string) => Promise<string | null>) | undefined;
}
