/**
 * Every key the app answers outside an editor. The key handler, the `?` help and the tests all
 * read this one table, so the help cannot drift from what the keys do.
 */
import { copy, type CopyRef } from "../lib/copy";
import { parseKeys } from "@context/ui/keys";

/** A part of the screen with a cursor. The composer is an editor, reached with `i`, not a region. */
export type Region = "sidebar" | "transcript" | "requests" | "form" | "issues" | "providers";

export const regionLabel = (region: Region): CopyRef => copy(`agents.region.${region}`);

/** Actions any region can take: cursor movement, implemented once for every region. */
export type ListAction = "down" | "up" | "top" | "bottom";

export type GlobalAction =
  | "threadNext"
  | "threadPrevious"
  | "regionNext"
  | "regionPrevious"
  | "goRequests"
  | "goIssues"
  | "goProviders"
  | "goOutliner"
  | "goCanvas"
  | "goVerify"
  | "insert"
  | "newThread"
  | "stop"
  | "exit"
  | "help";

/** Actions a region implements itself. */
interface RegionActions {
  readonly sidebar: "open" | "preview" | "rename" | "archive" | "unarchive";
  readonly transcript:
    | "toggle"
    | "expandAll"
    | "collapseAll"
    | "yank"
    | "rewind"
    | "halfPageDown"
    | "halfPageUp"
    | "lineDown"
    | "lineUp"
    | "pickModel"
    | "pickTraits"
    | "pickAccess"
    | "pickMode";
  readonly requests: "activate";
  readonly form:
    | "choose"
    | "pickProject"
    | "pickWorkspace"
    | "pickBranch"
    | "pickProvider"
    | "pickModel"
    | "pickTraits"
    | "pickAccess"
    | "pickMode"
    | "addProject"
    | "pickMachine"
    | "setupProviders";
  readonly providers: "activate" | "pickMachine" | "refresh" | "toggleEnable" | "toggleConfig";
  readonly issues:
    | "openIssue"
    | "toggleSection"
    | "restartBuild"
    | "backToList"
    | "spawnIssue"
    | "approveIssue"
    | "rejectIssue"
    | "parkIssue"
    | "blockIssue"
    | "newIssue"
    | "newBlockedIssue"
    | "editIssue"
    | "noteIssue"
    | "filterIssues"
    | "tabNext"
    | "tabPrev"
    | "appNext"
    | "appPrev"
    | "dismissIssue"
    | "undoIssue";
}

export type RegionAction = RegionActions[Region];
export type Action = GlobalAction | ListAction | RegionAction;

export interface Binding {
  readonly keys: readonly string[];
  readonly action: Action;
  /** `global`, or the regions where the binding applies. */
  readonly scope: "global" | readonly Region[];
  /** Cross-surface shell binding active even inside embedded surfaces that don't own its leader. */
  readonly shell?: boolean;
  /** Takes a count, as `3j` does. */
  readonly count?: boolean;
  /** Acts on key repeat. Only movement does: a held key must never answer or archive twice. */
  readonly repeat?: boolean;
}

const ALL_REGIONS: readonly Region[] = ["sidebar", "transcript", "requests", "form", "issues", "providers"];
const LISTS: readonly Region[] = ["sidebar", "transcript", "requests", "issues", "providers"];

function bind(
  sequences: string,
  action: Action,
  scope: Binding["scope"],
  flags: { count?: boolean; repeat?: boolean; shell?: boolean } = {},
): Binding[] {
  return sequences.split(" ").map((sequence) => ({ keys: parseKeys(sequence), action, scope, ...flags }));
}

/** What the `?` help says a binding does: one catalog entry per action. */
export const helpFor = (binding: Binding): CopyRef => copy(`agents.keys.${binding.action}`);

const MOVE = { count: true, repeat: true } as const;
const SHELL = { shell: true } as const;

export const BINDINGS: readonly Binding[] = [
  ...bind("J", "threadNext", "global", MOVE),
  ...bind("K", "threadPrevious", "global", MOVE),
  ...bind("L <Tab>", "regionNext", "global", { repeat: true }),
  ...bind("H <S-Tab>", "regionPrevious", "global", { repeat: true }),
  ...bind("gr", "goRequests", "global"),
  ...bind("gi", "goIssues", "global", SHELL),
  ...bind("gv", "goVerify", "global", SHELL),
  ...bind("gp", "goProviders", "global", SHELL),
  ...bind("i", "insert", "global"),
  ...bind("gn", "newThread", "global", SHELL),
  ...bind("<C-c>", "stop", "global"),
  ...bind("?", "help", "global", SHELL),

  ...bind("j <Down>", "down", ALL_REGIONS, MOVE),
  ...bind("k <Up>", "up", ALL_REGIONS, MOVE),
  ...bind("gg", "top", LISTS),
  ...bind("G", "bottom", LISTS),

  ...bind("<CR> l", "open", ["sidebar"]),
  ...bind("o", "preview", ["sidebar"]),
  ...bind("r", "rename", ["sidebar"]),
  ...bind("dd", "archive", ["sidebar"]),
  ...bind("u", "unarchive", ["sidebar"]),

  ...bind("<CR> o za", "toggle", ["transcript"]),
  ...bind("zR", "expandAll", ["transcript"]),
  ...bind("zM", "collapseAll", ["transcript"]),
  ...bind("yy", "yank", ["transcript"]),
  ...bind("u", "rewind", ["transcript"]),
  ...bind("<C-d>", "halfPageDown", ["transcript"], { repeat: true }),
  ...bind("<C-u>", "halfPageUp", ["transcript"], { repeat: true }),
  ...bind("<C-e>", "lineDown", ["transcript"], { repeat: true }),
  ...bind("<C-y>", "lineUp", ["transcript"], { repeat: true }),

  ...bind("<CR> <Space>", "activate", ["requests"]),

  ...bind("<CR> l", "choose", ["form"]),
  ...bind("p", "pickProject", ["form"]),
  ...bind("w", "pickWorkspace", ["form"]),
  ...bind("b", "pickBranch", ["form"]),
  ...bind("v", "pickProvider", ["form"]),
  ...bind("m", "pickModel", ["form", "transcript"]),
  ...bind("t", "pickTraits", ["form", "transcript"]),
  ...bind("a", "pickAccess", ["form", "transcript"]),
  ...bind("P", "pickMode", ["form", "transcript"]),
  ...bind("A", "addProject", ["form"]),
  ...bind("e", "pickMachine", ["form", "providers"]),
  ...bind("S", "setupProviders", ["form"]),

  ...bind("<CR> l", "activate", ["providers"]),
  ...bind("r", "refresh", ["providers"]),
  ...bind("t", "toggleEnable", ["providers"]),
  ...bind("c", "toggleConfig", ["providers"]),

  ...bind("<CR> l", "openIssue", ["issues"]),
  ...bind("o <Space> za", "toggleSection", ["issues"]),
  ...bind("R", "restartBuild", ["issues"]),
  ...bind("h", "backToList", ["issues"]),
  ...bind("s", "spawnIssue", ["issues"]),
  ...bind("a", "approveIssue", ["issues"]),
  ...bind("r", "rejectIssue", ["issues"]),
  ...bind("p", "parkIssue", ["issues"]),
  ...bind("b", "blockIssue", ["issues"]),
  ...bind("n", "newIssue", ["issues"]),
  ...bind("N", "newBlockedIssue", ["issues"]),
  ...bind("e", "editIssue", ["issues"]),
  ...bind("c", "noteIssue", ["issues"]),
  ...bind("f /", "filterIssues", ["issues"]),
  ...bind("]", "tabNext", ["issues"]),
  ...bind("[", "tabPrev", ["issues"]),
  ...bind("}", "appNext", ["issues"]),
  ...bind("{", "appPrev", ["issues"]),
  ...bind("dd", "dismissIssue", ["issues"]),
  ...bind("u", "undoIssue", ["issues"]),
];

/** Extra global bindings active only when embedded inside a host app (when `onExit` is registered). */
export const EMBEDDED_BINDINGS: readonly Binding[] = [...bind("go", "exit", "global", SHELL)];

/** Extra global bindings active when the host provides an embedded Outliner view (`outliner` snippet). */
export const OUTLINER_BINDINGS: readonly Binding[] = [...bind("go", "goOutliner", "global", SHELL)];

/** Extra global bindings active when the host provides an embedded Canvas view (`canvas` snippet). */
export const CANVAS_BINDINGS: readonly Binding[] = [...bind("gc", "goCanvas", "global", SHELL)];

function activeBindings(includeExit: boolean, includeOutliner: boolean, includeCanvas: boolean): readonly Binding[] {
  const extra: Binding[] = [];
  if (includeExit) extra.push(...EMBEDDED_BINDINGS);
  else if (includeOutliner) extra.push(...OUTLINER_BINDINGS);
  if (includeCanvas) extra.push(...CANVAS_BINDINGS);
  return extra.length > 0 ? [...BINDINGS, ...extra] : BINDINGS;
}

export function bindingsFor(
  region: Region | null,
  includeExit = false,
  includeOutliner = false,
  includeCanvas = false,
): readonly Binding[] {
  const all = activeBindings(includeExit, includeOutliner, includeCanvas);
  return all.filter((binding) => binding.scope === "global" || (region !== null && binding.scope.includes(region)));
}

/** Cross-surface shell bindings active even inside embedded surfaces (e.g. Canvas). */
export function shellBindingsFor(
  includeExit = false,
  includeOutliner = false,
  includeCanvas = false,
): readonly Binding[] {
  return activeBindings(includeExit, includeOutliner, includeCanvas).filter((binding) => binding.shell === true);
}

export const ALL_REGION_NAMES = ALL_REGIONS;
