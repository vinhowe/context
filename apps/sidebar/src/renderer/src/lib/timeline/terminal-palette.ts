// Cmd+T palette provider for workspace terminals: jump to any active terminal across machines
// or launch a new terminal (on the active task's machine, local, or any connected SSH peer).
import {
  agentsMachines,
  type AgentTerminalSummary,
  type SurfacePaletteCommand,
  type SurfacePaletteItem,
  type SurfacePaletteProvider,
} from "@context/agents";

export interface TerminalPaletteDeps {
  readonly isActive: () => boolean;
  readonly getTerminals: () => readonly AgentTerminalSummary[];
  readonly onOpenTerminal: (
    ref: {
      readonly environmentId: string;
      readonly threadId: string;
      readonly terminalId: string;
      readonly cwd?: string;
    },
    split?: boolean,
  ) => void;
  readonly onCreateTerminal: (opts?: { readonly environmentId?: string; readonly split?: boolean }) => Promise<void>;
}

function shortenPath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

function buildTerminalCommands(deps: TerminalPaletteDeps): readonly SurfacePaletteCommand[] {
  const machines = agentsMachines();
  const cmds: SurfacePaletteCommand[] = [
    {
      kind: "command",
      key: "terminal:new",
      title: "New terminal",
      surface: "Terminal",
      category: "Terminal",
      keywords: "terminal shell pty bash zsh console",
      run: () => void deps.onCreateTerminal(),
    },
    {
      kind: "command",
      key: "terminal:split-new",
      title: "Split new terminal",
      surface: "Terminal",
      category: "Terminal",
      keywords: "terminal shell split pane",
      run: () => void deps.onCreateTerminal({ split: true }),
    },
  ];
  if (machines.length <= 1) return cmds;
  for (const machine of machines) {
    cmds.push({
      kind: "command",
      key: `terminal:new:${machine.id}`,
      title: `New terminal on ${machine.label}`,
      surface: "Terminal",
      category: "Terminal",
      keywords: `terminal shell ssh ${machine.label}`,
      run: () => void deps.onCreateTerminal({ environmentId: machine.id }),
    });
  }
  return cmds;
}

export function createTerminalPaletteProvider(deps: TerminalPaletteDeps): SurfacePaletteProvider {
  return {
    id: "terminal",
    label: "Terminal",
    isActive: deps.isActive,
    getCommands: () => buildTerminalCommands(deps),
    getItems: (): readonly SurfacePaletteItem[] =>
      deps.getTerminals().map((term) => ({
        kind: "surface_item",
        key: `terminal:item:${term.key}`,
        title: term.title,
        subtitle: `${term.machineLabel}, ${shortenPath(term.cwd)}`,
        badge: "Terminal",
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
