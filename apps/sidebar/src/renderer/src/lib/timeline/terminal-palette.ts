// Cmd+T palette provider for workspace terminals: jump to any active terminal across machines
// or launch a new terminal on the resolved default target (focused pane -> MRU) or any alternate target.
import type {
  AgentTerminalSummary,
  SurfacePaletteCommand,
  SurfacePaletteItem,
  SurfacePaletteProvider,
} from "@context/agents";
import { shortenTerminalPath, type TerminalLaunchPlan, type TerminalLaunchTarget } from "./terminal-actions";

export interface TerminalPaletteDeps {
  readonly isActive: () => boolean;
  readonly isTerminalFocused?: () => boolean;
  readonly getTerminals: () => readonly AgentTerminalSummary[];
  readonly getLaunchPlan: () => TerminalLaunchPlan;
  readonly onOpenTerminal: (
    ref: {
      readonly environmentId: string;
      readonly threadId: string;
      readonly terminalId: string;
      readonly cwd?: string;
    },
    split?: boolean,
  ) => void;
  readonly onCreateTerminal: (opts?: {
    readonly target?: TerminalLaunchTarget;
    readonly split?: boolean;
  }) => Promise<void>;
}

function targetCommandTitle(target: TerminalLaunchTarget): string {
  return target.kind === "machine" ? `New terminal on ${target.machineLabel}` : `New terminal in ${target.sourceLabel}`;
}

function buildTerminalCommands(deps: TerminalPaletteDeps, query: string): readonly SurfacePaletteCommand[] {
  const plan = deps.getLaunchPlan();
  const def = plan.defaultTarget;
  const searching = query.trim().length > 0;
  const terminalFocused = deps.isTerminalFocused?.() ?? false;
  const defaultKeywords = `terminal shell pty bash zsh console ${def?.detail ?? ""} ${def?.shortLabel ?? ""}`;

  const cmds: SurfacePaletteCommand[] = [
    {
      kind: "command",
      key: "terminal:new",
      title: "New terminal",
      ...(def ? { subtitle: def.detail } : {}),
      surface: "Terminal",
      category: "Terminal",
      keywords: defaultKeywords,
      onSplit: () => void deps.onCreateTerminal({ ...(def ? { target: def } : {}), split: true }),
      run: () => void deps.onCreateTerminal(def ? { target: def } : undefined),
    },
  ];

  if (searching || terminalFocused) {
    cmds.push({
      kind: "command",
      key: "terminal:split-new",
      title: "Split new terminal",
      ...(def ? { subtitle: def.detail } : {}),
      surface: "Terminal",
      category: "Terminal",
      keywords: `terminal shell split pane ${def?.detail ?? ""}`,
      run: () => void deps.onCreateTerminal({ ...(def ? { target: def } : {}), split: true }),
    });
  }

  if (!searching) return cmds;

  for (const target of plan.targets.slice(1)) {
    cmds.push({
      kind: "command",
      key: `terminal:new:${target.key}`,
      title: targetCommandTitle(target),
      subtitle: target.detail,
      surface: "Terminal",
      category: "Terminal",
      keywords: `terminal shell ssh ${target.machineLabel} ${target.sourceLabel} ${target.detail}`,
      onSplit: () => void deps.onCreateTerminal({ target, split: true }),
      run: () => void deps.onCreateTerminal({ target }),
    });
  }
  return cmds;
}

export function createTerminalPaletteProvider(deps: TerminalPaletteDeps): SurfacePaletteProvider {
  return {
    id: "terminal",
    label: "Terminal",
    isActive: deps.isActive,
    getCommands: (query) => buildTerminalCommands(deps, query),
    getItems: (): readonly SurfacePaletteItem[] =>
      deps.getTerminals().map((term) => ({
        kind: "surface_item",
        key: `terminal:item:${term.key}`,
        title: term.title,
        subtitle: `${term.machineLabel}, ${shortenTerminalPath(term.cwd)}`,
        badge: "Terminal",
        icon: "terminal",
        keywords: `terminal shell ${term.title} ${term.cwd} ${term.machineLabel}`,
        onSplit: () =>
          deps.onOpenTerminal(
            { environmentId: term.environmentId, threadId: term.threadId, terminalId: term.terminalId, cwd: term.cwd },
            true,
          ),
        run: () =>
          deps.onOpenTerminal({
            environmentId: term.environmentId,
            threadId: term.threadId,
            terminalId: term.terminalId,
            cwd: term.cwd,
          }),
      })),
  };
}
