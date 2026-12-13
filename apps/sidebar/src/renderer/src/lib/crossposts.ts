// Cross-post parents & visual outline grouping: the ONE canonical source of truth for which
// other non-buffer threads an entry is filed into, how consecutive siblings coalesce into
// selectable/foldable GroupLine headers, and every line's visual indentation depth. Shared by
// outline building (selection.svelte.ts), rendering (Outline.svelte / CrossPosts.svelte /
// NewRow.svelte), in-place writing (newrow.ts), nesting (nesting.ts), and gf (goto.ts).
import { nameOf, type Span } from "$shared/buffers";
import type { Entry, Id, Model } from "$shared/model";
import { isGlance } from "./glance";
import { isGroup, isRow, type CrossPost, type GroupLine, type Line } from "./lines";
import { isDirectorySection, type Row } from "./outline";
import { formatQualifiedTitle, qualifiedParts } from "./outlinepath";
import { dayTitle } from "./plantext";

export type { CrossPost };

function crossPostFor(model: Model, entry: Entry, context: Id | null, isPrivate?: boolean): CrossPost {
  const parts = qualifiedParts(model, entry, context);
  const { trail, leaf } = parts;
  return {
    id: entry.id,
    title: formatQualifiedTitle(parts),
    ...(trail.length ? { trail, leaf } : {}),
    ...(isPrivate ? { private: true } : {}),
  };
}

/** Other live, non-buffer threads `entry` is filed into besides `context`. */
export function otherParentsOf(model: Model, entry: Entry, context: Id | null): Entry[] {
  const out: Entry[] = [];
  for (const id of entry.filings.keys()) {
    // (An undone thread is deleted; a buffer is where it shows at Today, not a thread to name.)
    if (id === context || model.buffers.has(id)) continue;
    const parent = model.get(id);
    if (parent && parent.deleted !== true) out.push(parent);
  }
  return out;
}

const SPAN_RANK: Record<Span, number> = { day: 0, week: 1, month: 2 };

function bufferTitle(span: Span, of: string, today?: string): string {
  if (span === "day") return today ? dayTitle(of, today) : nameOf(span, of);
  const full = nameOf(span, of);
  if (!today) return full;
  const year = today.slice(0, 4);
  return span === "week" ? full.replace(`, ${year}`, "") : full.replace(` ${year}`, "");
}

/** Most specific live buffer (day > week > month, newest period first) an entry is filed in. */
function bufferOriginOf(model: Model, entry: Entry, today?: string): CrossPost[] {
  const candidates: { id: Id; span: Span; of: string }[] = [];
  for (const id of entry.filings.keys()) {
    const key = model.buffers.keyOf(id);
    if (!key || model.get(id)?.deleted === true) continue;
    candidates.push({ id, span: key.span, of: key.of });
  }
  candidates.sort((a, b) => SPAN_RANK[a.span] - SPAN_RANK[b.span] || (a.of > b.of ? -1 : a.of < b.of ? 1 : 0));
  const best = candidates[0];
  return best ? [{ id: best.id, title: bufferTitle(best.span, best.of, today) }] : [];
}

/** Canonical cross-post parents for an outline row. Suppressed ONLY in thread-index sections
 *  (`recent` / `areas`), never because a bullet happens to have children (`row.thread`). In
 *  `links` (Linked from), entries filed only in day/week/month buffers surface their buffer so
 *  backlinks from Today or past days show a clean day origin header. */
export function crossPostsOf(model: Model, row: Row, today?: string): CrossPost[] {
  if (isDirectorySection(row.section)) return [];
  const parents = otherParentsOf(model, row.entry, row.context).map((t) => crossPostFor(model, t, row.context));
  if (parents.length || row.section !== "links") return parents;
  return bufferOriginOf(model, row.entry, today);
}

/** Resolve explicit extra thread ids (e.g. from a NewRow's `#` choices) into displayable parents. */
export function crossPostsFromIds(model: Model, ids: readonly Id[], context: Id | null): CrossPost[] {
  const seen = new Set<Id>();
  const out: CrossPost[] = [];
  for (const id of ids) {
    if (id === context || model.buffers.has(id) || seen.has(id)) continue;
    const parent = model.get(id);
    if (!parent || parent.deleted === true) continue;
    seen.add(id);
    out.push(crossPostFor(model, parent, context));
  }
  return out;
}

function sortedIds(parents: readonly CrossPost[]): string {
  return parents
    .map((p) => p.id)
    .sort()
    .join(",");
}

export function sameParents(a: readonly CrossPost[], b: readonly CrossPost[]): boolean {
  return a.length === b.length && sortedIds(a) === sortedIds(b);
}

export interface GroupOutlineOpts {
  model: Model;
  shut: readonly string[];
  atGlance?: boolean;
  today?: string;
  /** Entries currently masked by privacy (used to fold private backlinks under `Thread N`). */
  hidden?: ReadonlySet<Id>;
  /** Ephemeral inline-peeked private GroupLine keys (session-only, never persisted). */
  peeked?: ReadonlySet<string>;
  /** Optional break predicate on raw input line index (e.g. day/time break in a filtered log). */
  hasBreak?: (rawIndex: number) => boolean;
}

interface RawNode {
  line: Line;
  rawIndex: number;
  children: RawNode[];
}

interface PendingRun {
  sig: string;
  parents: readonly CrossPost[];
  baseVisualDepth: number;
  nodes: RawNode[];
  privateRoot?: Id;
}

interface ParentScope {
  parentKey: string | null;
  parentPath: string | null;
}

/** Parse flat pre-order `Line[]` into a sibling forest so grouping operates on siblings without
 *  expanded children splitting a parent's cross-post run. */
function parseTree(lines: readonly Line[]): RawNode[] {
  const roots: RawNode[] = [];
  const stack: RawNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const node: RawNode = { line, rawIndex: i, children: [] };
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (!top || top.line.depth < line.depth) break;
      stack.pop();
    }
    const parent = stack[stack.length - 1];
    if (parent && (isRow(parent.line) || "quiet" in parent.line)) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push(node);
  }
  return roots;
}

function runSignature(row: Row, parents: readonly CrossPost[]): string {
  return `${String(row.depth)}|${row.section ?? ""}|${row.context ?? ""}|${sortedIds(parents)}`;
}

class OutlineGrouper {
  readonly out: Line[] = [];
  private readonly model: Model;
  private readonly shut: ReadonlySet<string>;
  private readonly atGlance: boolean;
  private readonly today: string | undefined;
  private readonly hidden: ReadonlySet<Id>;
  private readonly peeked: ReadonlySet<string>;
  private readonly hasBreak: (rawIndex: number) => boolean;
  private readonly keyCounts = new Map<string, number>();

  constructor(opts: GroupOutlineOpts) {
    this.model = opts.model;
    this.shut = new Set(opts.shut);
    this.atGlance = opts.atGlance ?? false;
    this.today = opts.today;
    this.hidden = opts.hidden ?? new Set();
    this.peeked = opts.peeked ?? new Set();
    this.hasBreak = opts.hasBreak ?? (() => false);
  }

  private uniqueKey(base: string): string {
    const n = (this.keyCounts.get(base) ?? 0) + 1;
    this.keyCounts.set(base, n);
    return n === 1 ? base : `${base}#${String(n)}`;
  }

  private rootBase(line: Line, baseVisualDepth: number, isRoot: boolean): number {
    if (isRoot && isRow(line) && this.atGlance && isGlance(line.section)) return 1;
    return baseVisualDepth;
  }

  private emitGroupedRows(nodes: readonly RawNode[], group: GroupLine): void {
    for (const node of nodes) {
      if (!isRow(node.line)) continue;
      const row: Row = {
        ...node.line,
        visualDepth: group.visualDepth + 1,
        groupKey: group.key,
        crossPosts: group.parents,
      };
      this.out.push(row);
      this.emitSiblings(node.children, { parentKey: row.key, parentPath: row.key }, row.visualDepth + 1);
    }
  }

  private flushRun(run: PendingRun | null, scope: ParentScope): void {
    const first = run?.nodes[0]?.line;
    if (!run || !isRow(first)) return;
    const prefix = scope.parentPath ?? (first.section ? `section:${first.section}` : (first.context ?? ""));
    const key = this.uniqueKey(`${prefix}/@group:${sortedIds(run.parents)}`);
    const isPrivate = run.privateRoot !== undefined;
    const expanded = isPrivate ? this.peeked.has(key) : !this.shut.has(key);
    let parents = run.parents;
    if (isPrivate && run.privateRoot) {
      const rootEntry = this.model.get(run.privateRoot);
      parents =
        expanded && rootEntry
          ? [crossPostFor(this.model, rootEntry, first.context, true)]
          : [
              {
                id: run.privateRoot,
                title: this.model.privacy.genericLabel(this.model, run.privateRoot),
                private: true,
              },
            ];
    }
    const group: GroupLine = {
      key,
      depth: first.depth,
      visualDepth: run.baseVisualDepth,
      expanded,
      section: first.section,
      context: first.context,
      parentKey: scope.parentKey,
      parents,
      count: run.nodes.length,
      firstEntry: first.entry.id,
      ...(isPrivate ? { private: true } : {}),
    };
    this.out.push(group);
    if (group.expanded) this.emitGroupedRows(run.nodes, group);
  }

  private emitNonRow(node: RawNode, scope: ParentScope, baseVisualDepth: number): void {
    const line = node.line;
    if ("heading" in line) {
      this.out.push({ ...line, visualDepth: baseVisualDepth });
    } else if ("quiet" in line) {
      this.out.push({ ...line, visualDepth: baseVisualDepth });
    } else if (isGroup(line)) {
      this.out.push({ ...line, visualDepth: baseVisualDepth });
    }
    if (node.children.length) {
      this.emitSiblings(node.children, { parentKey: line.key, parentPath: line.key }, baseVisualDepth + 1);
    }
  }

  private addToRun(
    pending: PendingRun | null,
    node: RawNode,
    meta: { sig: string; parents: readonly CrossPost[]; baseVisualDepth: number; scope: ParentScope; privateRoot?: Id },
  ): PendingRun {
    if (pending?.sig === meta.sig && !this.hasBreak(node.rawIndex)) {
      pending.nodes.push(node);
      return pending;
    }
    this.flushRun(pending, meta.scope);
    return {
      sig: meta.sig,
      parents: meta.parents,
      baseVisualDepth: meta.baseVisualDepth,
      nodes: [node],
      ...(meta.privateRoot ? { privateRoot: meta.privateRoot } : {}),
    };
  }

  emitSiblings(nodes: readonly RawNode[], scope: ParentScope, baseVisualDepth: number): void {
    const isRoot = scope.parentKey === null;
    let pending: PendingRun | null = null;
    for (const node of nodes) {
      if (!isRow(node.line)) {
        this.flushRun(pending, scope);
        pending = null;
        this.emitNonRow(node, scope, baseVisualDepth);
        continue;
      }
      const nodeBase = this.rootBase(node.line, baseVisualDepth, isRoot);
      if (this.hidden.has(node.line.entry.id)) {
        const rootId = this.model.privacy.rootOf(this.model, node.line.entry.id) ?? node.line.entry.id;
        const privParents: CrossPost[] = [
          { id: rootId, title: this.model.privacy.genericLabel(this.model, rootId), private: true },
        ];
        const sig = `${runSignature(node.line, privParents)}|priv`;
        pending = this.addToRun(pending, node, {
          sig,
          parents: privParents,
          baseVisualDepth: nodeBase,
          scope,
          privateRoot: rootId,
        });
        continue;
      }
      const parents = crossPostsOf(this.model, node.line, this.today).map((p) => {
        if (!this.model.privacy.scope(this.model).has(p.id)) return p;
        const masked = this.hidden.has(p.id);
        return {
          ...p,
          title: masked ? this.model.privacy.genericLabel(this.model, p.id) : p.title,
          private: true,
        };
      });
      if (!parents.length) {
        this.flushRun(pending, scope);
        pending = null;
        const row: Row = { ...node.line, visualDepth: nodeBase };
        this.out.push(row);
        this.emitSiblings(node.children, { parentKey: row.key, parentPath: row.key }, row.visualDepth + 1);
        continue;
      }
      const sig = runSignature(node.line, parents);
      pending = this.addToRun(pending, node, { sig, parents, baseVisualDepth: nodeBase, scope });
    }
    this.flushRun(pending, scope);
  }
}

/** Transform raw outline lines into the canonical visual outline: inserts selectable/foldable
 *  GroupLine headers for contiguous sibling runs sharing cross-post parents, omits folded runs,
 *  and sets authoritative `visualDepth` monotonically across all rows and descendants. */
export function groupOutline(rawLines: readonly Line[], opts: GroupOutlineOpts): Line[] {
  const grouper = new OutlineGrouper(opts);
  grouper.emitSiblings(parseTree(rawLines), { parentKey: null, parentPath: null }, 0);
  return grouper.out;
}

export interface NewRowSlot {
  at: string | null;
  above: boolean;
  depth: number;
  parent?: string;
  context: Id | null;
  extra: readonly Id[];
}

export interface NewRowPreview {
  baseDepth: number;
  rowDepth: number;
  previewParents: readonly CrossPost[];
}

function parentRowBefore(rows: readonly Line[], from: number, targetDepth: number): Row | undefined {
  for (let i = from; i >= 0; i--) {
    const l = rows[i];
    if (!l || isGroup(l)) continue;
    if (!isRow(l)) return undefined;
    if (l.depth === targetDepth) return l;
    if (l.depth < targetDepth) return undefined;
  }
  return undefined;
}

function findGroup(rows: readonly Line[], key: string | undefined): GroupLine | undefined {
  return key ? rows.find((l): l is GroupLine => isGroup(l) && l.key === key) : undefined;
}

/** Walk backward from index `from` to find the nearest preceding sibling Row at model `depth`,
 *  skipping open GroupLines (and stopping at folded GroupLines or shallower lines). */
export function precedingSiblingAt(rows: readonly Line[], from: number, depth: number): Row | undefined {
  for (let i = from; i >= 0; i--) {
    const l = rows[i];
    if (!l) continue;
    if (isGroup(l)) {
      if (l.depth < depth || (l.depth === depth && !l.expanded)) return undefined;
      continue;
    }
    if (!isRow(l) || l.depth < depth) return undefined;
    if (l.depth === depth) return l;
  }
  return undefined;
}

function enclosingGroupForSlot(rows: readonly Line[], slot: NewRowSlot, atIndex: number): GroupLine | undefined {
  const atLine = atIndex >= 0 ? rows[atIndex] : undefined;
  if (isGroup(atLine) && !slot.above) return atLine;
  if (slot.above) {
    return isRow(atLine) && atLine.depth === slot.depth ? findGroup(rows, atLine.groupKey) : undefined;
  }
  if (atIndex < 0) return undefined;
  const prev = precedingSiblingAt(rows, atIndex, slot.depth);
  return prev && prev.context === slot.context ? findGroup(rows, prev.groupKey) : undefined;
}

function parentLineBaseDepth(p: Line | undefined, atGlance: boolean): number | undefined {
  if (isRow(p)) return p.visualDepth + 1;
  if (isGroup(p)) return p.visualDepth;
  if (p && "heading" in p && atGlance && isGlance(p.heading)) return 1;
  return undefined;
}

function baseDepthForSlot(rows: readonly Line[], slot: NewRowSlot, atIndex: number, atGlance: boolean): number {
  const fromParent = slot.parent
    ? parentLineBaseDepth(
        rows.find((l) => l.key === slot.parent),
        atGlance,
      )
    : undefined;
  if (fromParent !== undefined) return fromParent;
  const parent = slot.depth > 0 ? parentRowBefore(rows, atIndex, slot.depth - 1) : undefined;
  if (parent) return parent.visualDepth + 1;
  const atLine = atIndex >= 0 ? rows[atIndex] : undefined;
  return atGlance && atLine && isGlance(atLine.section) ? 1 : slot.depth;
}

/** Visual indentation and preview header for an active NewRow, using the exact same visualDepth
 *  and cross-post grouping rules as saved rows. */
export function newRowPreview(rows: readonly Line[], model: Model, slot: NewRowSlot, atGlance: boolean): NewRowPreview {
  const atIndex = slot.at === null ? rows.length - 1 : rows.findIndex((l) => l.key === slot.at);
  const baseDepth = baseDepthForSlot(rows, slot, atIndex, atGlance);
  const parents = crossPostsFromIds(model, slot.extra, slot.context);
  if (!parents.length) return { baseDepth, rowDepth: baseDepth, previewParents: [] };
  const group = enclosingGroupForSlot(rows, slot, atIndex);
  if (group && group.expanded && group.context === slot.context && sameParents(parents, group.parents)) {
    return { baseDepth: group.visualDepth, rowDepth: group.visualDepth + 1, previewParents: [] };
  }
  return { baseDepth, rowDepth: baseDepth + 1, previewParents: parents };
}
