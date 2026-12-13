// Unified omnibox + workspace surface ranking for WorkspacePanePicker: merges open tabs,
// agent threads, canvas boards, outliner notes, Chrome/Context history, URL navigation,
// Google search suggestions, and inline domain autofill.
import type { AgentTerminalSummary, AgentThreadSummary } from "@context/agents";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import { classifyBrowserInput, normalizedUrlMatchKey } from "$shared/browser-url";
import type { BrowserHistoryEntry } from "$shared/chrome-import";
import { buildOmniboxItems, cleanDisplayUrl, computeInlineCompletion, type InlineCompletion } from "../browser/omnibox";
import type { TerminalLaunchTarget } from "./terminal-actions";
import {
  agentLinkKey,
  taskAgentLinks,
  taskCanvasLinks,
  taskOutlinerLinks,
  taskTabUids,
  taskTerminalLinks,
  terminalLinkKey,
  type CanvasBoardOption,
  type OutlinerThreadOption,
  type PaneSurface,
  type TimelineTask,
} from "./types";

export type PanePickerChoice =
  | {
      readonly kind: "surface";
      readonly key: string;
      readonly icon: "globe" | "bot" | "pen" | "list-tree" | "terminal";
      readonly title: string;
      readonly subtitle: string;
      readonly inWorkspace: boolean;
      readonly badge?: "pinned" | "open-tab";
      readonly surface: PaneSurface;
      readonly acceptText?: string;
    }
  | {
      readonly kind: "url";
      readonly key: string;
      readonly icon: "globe" | "clock";
      readonly title: string;
      readonly subtitle: string;
      readonly url: string;
      readonly acceptText: string;
      readonly isGo?: boolean;
    }
  | {
      readonly kind: "create-terminal";
      readonly key: string;
      readonly icon: "terminal";
      readonly title: string;
      readonly subtitle: string;
      readonly isDefault: boolean;
      readonly target: TerminalLaunchTarget;
      readonly acceptText?: undefined;
    }
  | {
      readonly kind: "search";
      readonly key: string;
      readonly icon: "search";
      readonly title: string;
      readonly subtitle: string;
      readonly query: string;
      readonly acceptText: string;
    };

export interface PanePickerInput {
  readonly query: string;
  readonly activeTask: TimelineTask | null;
  readonly liveTabs: readonly BrowserTabSummary[];
  readonly agentThreads: readonly AgentThreadSummary[];
  readonly canvasBoards: readonly CanvasBoardOption[];
  readonly outlinerThreads: readonly OutlinerThreadOption[];
  readonly terminals?: readonly AgentTerminalSummary[];
  readonly terminalTargets?: readonly TerminalLaunchTarget[];
  readonly history: readonly BrowserHistoryEntry[];
  readonly searchSuggestions: readonly string[];
  readonly nowMs?: number;
}

export interface PanePickerModelResult {
  readonly choices: readonly PanePickerChoice[];
  readonly inlineCompletion: InlineCompletion | null;
}

type SurfaceChoice = Extract<PanePickerChoice, { kind: "surface" }>;

function matchesAllTokens(haystack: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const lower = haystack.toLowerCase();
  return tokens.every((t) => lower.includes(t));
}

function collectLinkedSets(task: TimelineTask | null) {
  if (!task) {
    const empty = new Set<string>();
    return { tabs: empty, agents: empty, boards: empty, outliner: empty, terminals: empty };
  }
  return {
    tabs: new Set(taskTabUids(task)),
    agents: new Set(taskAgentLinks(task).map((a) => agentLinkKey(a.environmentId, a.threadId))),
    boards: new Set(taskCanvasLinks(task).map((c) => c.boardId)),
    outliner: new Set(taskOutlinerLinks(task).map((o) => o.threadId)),
    terminals: new Set(taskTerminalLinks(task).map((t) => terminalLinkKey(t.environmentId, t.threadId, t.terminalId))),
  };
}

function buildTerminalChoices(
  terminals: readonly AgentTerminalSummary[] | undefined,
  linked: ReadonlySet<string>,
  tokens: readonly string[],
): SurfaceChoice[] {
  return (terminals ?? [])
    .filter((t) => matchesAllTokens(`${t.title} ${t.cwd} ${t.machineLabel} terminal shell`, tokens))
    .map((term) => {
      const lk = terminalLinkKey(term.environmentId, term.threadId, term.terminalId);
      return {
        kind: "surface",
        key: `terminal:${lk}`,
        icon: "terminal",
        title: term.title,
        subtitle: `${term.machineLabel}, ${term.cwd.replace(/^\/(?:Users|home)\/[^/]+/, "~")}`,
        inWorkspace: linked.has(lk),
        surface: {
          kind: "terminal",
          environmentId: term.environmentId,
          threadId: term.threadId,
          terminalId: term.terminalId,
          cwd: term.cwd,
        },
      };
    });
}

function buildCreateTerminalChoices(
  targets: readonly TerminalLaunchTarget[] | undefined,
  tokens: readonly string[],
): Extract<PanePickerChoice, { kind: "create-terminal" }>[] {
  if (!targets || targets.length === 0 || tokens.length === 0) return [];
  const out: Extract<PanePickerChoice, { kind: "create-terminal" }>[] = [];
  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    if (!target) continue;
    const isDefault = i === 0;
    const title = isDefault
      ? "New terminal"
      : target.kind === "machine"
        ? `New terminal on ${target.machineLabel}`
        : `New terminal in ${target.sourceLabel}`;
    const haystack = `${title} ${target.detail} ${target.shortLabel} terminal shell pty bash zsh`;
    if (!matchesAllTokens(haystack, tokens)) continue;
    out.push({
      kind: "create-terminal",
      key: `create-terminal:${target.key}`,
      icon: "terminal",
      title,
      subtitle: target.detail,
      isDefault,
      target,
    });
  }
  return out;
}

function buildSurfaceChoices(input: PanePickerInput, tokens: readonly string[]): SurfaceChoice[] {
  const linked = collectLinkedSets(input.activeTask);
  const tabs: SurfaceChoice[] = input.liveTabs
    .filter((t) => matchesAllTokens(`${t.title} ${t.url}`, tokens))
    .map((tab) => ({
      kind: "surface",
      key: `tab:${tab.uid}`,
      icon: "globe",
      title: tab.title || cleanDisplayUrl(tab.url),
      subtitle: cleanDisplayUrl(tab.url),
      inWorkspace: linked.tabs.has(tab.uid),
      ...(tab.pinned ? { badge: "pinned" as const } : {}),
      surface: { kind: "browser", tabUid: tab.uid },
      acceptText: cleanDisplayUrl(tab.url),
    }));
  const agents: SurfaceChoice[] = input.agentThreads
    .filter((a) => !a.archived && matchesAllTokens(`${a.title} ${a.projectName} ${a.machineLabel}`, tokens))
    .map((agent) => ({
      kind: "surface",
      key: `agent:${agentLinkKey(agent.environmentId, agent.threadId)}`,
      icon: "bot",
      title: agent.title,
      subtitle: `${agent.projectName}, ${agent.machineLabel}`,
      inWorkspace: linked.agents.has(agentLinkKey(agent.environmentId, agent.threadId)),
      surface: { kind: "agent", environmentId: agent.environmentId, threadId: agent.threadId },
    }));
  const boards: SurfaceChoice[] = input.canvasBoards
    .filter((b) => matchesAllTokens(`${b.title} canvas board`, tokens))
    .map((board) => ({
      kind: "surface",
      key: `canvas:${board.id}`,
      icon: "pen",
      title: board.title,
      subtitle: "Canvas board",
      inWorkspace: linked.boards.has(board.id),
      surface: { kind: "canvas", boardId: board.id },
    }));
  const notes: SurfaceChoice[] = input.outlinerThreads
    .filter((o) => matchesAllTokens(`${o.title} outliner note`, tokens))
    .map((thread) => ({
      kind: "surface",
      key: `outliner:${thread.id}`,
      icon: "list-tree",
      title: thread.title,
      subtitle: "Outliner thread",
      inWorkspace: linked.outliner.has(thread.id),
      surface: { kind: "outliner", threadId: thread.id },
    }));
  const terms = buildTerminalChoices(input.terminals, linked.terminals, tokens);
  return [...tabs, ...agents, ...terms, ...boards, ...notes].toSorted(
    (a, b) => Number(b.inWorkspace) - Number(a.inWorkspace),
  );
}

function historyChoicesFromOmnibox(
  omniboxItems: ReturnType<typeof buildOmniboxItems>,
  openUrlKeys: ReadonlySet<string>,
  limit: number,
): Extract<PanePickerChoice, { kind: "url" }>[] {
  const out: Extract<PanePickerChoice, { kind: "url" }>[] = [];
  for (const item of omniboxItems) {
    if (item.kind !== "history") continue;
    if (openUrlKeys.has(normalizedUrlMatchKey(item.url))) continue;
    out.push({
      kind: "url",
      key: item.id,
      icon: "clock",
      title: item.title,
      subtitle: item.displayUrl,
      url: item.url,
      acceptText: item.displayUrl,
    });
    if (out.length >= limit) break;
  }
  return out;
}

function searchChoicesFromOmnibox(
  omniboxItems: ReturnType<typeof buildOmniboxItems>,
  primaryQuery: string,
  includePrimary: boolean,
): Extract<PanePickerChoice, { kind: "search" }>[] {
  const out: Extract<PanePickerChoice, { kind: "search" }>[] = [];
  const seen = new Set<string>();
  const push = (query: string, key: string) => {
    const clean = query.trim();
    const norm = clean.toLowerCase();
    if (!clean || seen.has(norm)) return;
    seen.add(norm);
    out.push({
      kind: "search",
      key,
      icon: "search",
      title: clean,
      subtitle: "Google Search",
      query: clean,
      acceptText: clean,
    });
  };
  if (includePrimary && primaryQuery) push(primaryQuery, `search:${primaryQuery}`);
  for (const item of omniboxItems) {
    if (item.kind === "search") push(item.query, item.id);
  }
  return out;
}

function buildUrlLeadChoices(
  url: string,
  liveTabs: readonly BrowserTabSummary[],
  linkedTabs: ReadonlySet<string>,
): PanePickerChoice[] {
  const display = cleanDisplayUrl(url);
  const goChoice: PanePickerChoice = {
    kind: "url",
    key: `go:${url}`,
    icon: "globe",
    title: display,
    subtitle: url,
    url,
    acceptText: display,
    isGo: true,
  };
  const matchKey = normalizedUrlMatchKey(url);
  const openTab = liveTabs.find((t) => normalizedUrlMatchKey(t.url) === matchKey);
  if (!openTab) return [goChoice];
  return [
    goChoice,
    {
      kind: "surface",
      key: `open-tab:${openTab.uid}`,
      icon: "globe",
      title: openTab.title || display,
      subtitle: cleanDisplayUrl(openTab.url),
      inWorkspace: linkedTabs.has(openTab.uid),
      badge: "open-tab",
      surface: { kind: "browser", tabUid: openTab.uid },
      acceptText: cleanDisplayUrl(openTab.url),
    },
  ];
}

function dedupeChoices(items: readonly PanePickerChoice[], max: number): PanePickerChoice[] {
  const seen = new Set<string>();
  const out: PanePickerChoice[] = [];
  for (const item of items) {
    if (seen.has(item.key)) continue;
    seen.add(item.key);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

/** Build the unified omnibox + workspace surface list and optional inline domain completion. */
export function buildPanePickerModel(input: PanePickerInput): PanePickerModelResult {
  const trimmed = input.query.trim();
  const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  const omniboxItems = buildOmniboxItems({
    query: input.query,
    tabs: input.liveTabs,
    activeTabUid: null,
    history: input.history,
    searchSuggestions: input.searchSuggestions,
    nowMs: input.nowMs,
  });
  const inlineCompletion = computeInlineCompletion(input.query, omniboxItems);
  const surfaces = buildSurfaceChoices(input, tokens);
  const createTerminals = buildCreateTerminalChoices(input.terminalTargets, tokens);
  const openUrlKeys = new Set(input.liveTabs.map((t) => normalizedUrlMatchKey(t.url)));
  const history = historyChoicesFromOmnibox(omniboxItems, openUrlKeys, trimmed ? 8 : 6);

  if (!trimmed) {
    return { choices: dedupeChoices([...surfaces, ...history], 40), inlineCompletion: null };
  }

  const classified = classifyBrowserInput(trimmed);
  if (classified.kind === "url") {
    const linkedTabs = new Set(input.activeTask ? taskTabUids(input.activeTask) : []);
    const lead = buildUrlLeadChoices(classified.url, input.liveTabs, linkedTabs);
    const restSurfaces = surfaces.filter(
      (s) =>
        !(s.surface.kind === "browser" && normalizedUrlMatchKey(s.subtitle) === normalizedUrlMatchKey(classified.url)),
    );
    const searches = searchChoicesFromOmnibox(omniboxItems, trimmed, false);
    return { choices: dedupeChoices([...lead, ...history, ...restSurfaces, ...searches], 40), inlineCompletion };
  }

  const searches = searchChoicesFromOmnibox(omniboxItems, trimmed, true);
  // If inline domain completion matched (e.g. `gma` -> `gmail.com`), put the best history/tab hit first
  // so Enter navigates immediately just like Chrome's address bar.
  if (inlineCompletion && history.length > 0 && surfaces.every((s) => s.icon !== "globe")) {
    return { choices: dedupeChoices([...history, ...createTerminals, ...surfaces, ...searches], 40), inlineCompletion };
  }
  const workspaceSurfaces = surfaces.filter((s) => s.inWorkspace);
  const otherSurfaces = surfaces.filter((s) => !s.inWorkspace);
  return {
    choices: dedupeChoices([...workspaceSurfaces, ...createTerminals, ...otherSurfaces, ...history, ...searches], 40),
    inlineCompletion,
  };
}
