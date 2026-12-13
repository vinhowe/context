// Dependency-free public contract types shared between internal modules and `src/public.d.ts`.

export interface AgentDraftSeed {
  readonly text: string;
  readonly entryTitle?: string | undefined;
}

export interface NewThreadOptionSelection {
  readonly id: string;
  readonly value: string | boolean;
}

export interface NewThreadChoice {
  readonly environmentId: string;
  readonly projectId: string;
  readonly instanceId: string;
  readonly model: string;
  readonly runtimeMode: string;
  readonly interactionMode?: string | undefined;
  readonly modelOptions?: readonly NewThreadOptionSelection[] | undefined;
  readonly workspaceMode?: string | undefined;
  readonly baseRef?: string | undefined;
}

export interface AgentIssuesTarget {
  readonly tab?: "verify" | "ready" | "active" | "blocked" | "later" | "copy" | "all" | undefined;
  readonly issueId?: string | undefined;
}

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
