// Outline-path addressing (`parent/child`, `/child`, multi-level `a/b/c`) shared by the `#`
// mention picker (mention.svelte.ts), Switcher (Space / f / m / ⌘T), and inline link chips
// (refchips.ts).
//
// Bare queries (without `/`) only address global handles (`isAddressable`: explicitly titled,
// opened as a pursuit, or a top-level unparented container), so plain local outline bullets like
// `ideas` under `Context app` or `[research]` on Today never pollute bare `#ideas`. Typing `/`
// explicitly drills into ANY live child of the matched parent (named or unnamed, even empty
// leaf bullets), keeping local structure local while making it one-gesture addressable.
import { exactMatch, startsWords } from "$shared/fuzzy";
import { isThread, titleOf, type Entry, type Id, type Model } from "$shared/model";
import { named } from "$shared/names";
import { fuzzyFilter } from "@context/ui/keys";

interface PathMatch {
  entry: Entry;
  /** Matched ancestor chain from the first path segment down to `entry`'s parent. */
  trail: readonly Entry[];
}

interface PathCreate {
  /** Missing path segment names to create in sequence (1+ non-empty names). */
  names: readonly string[];
  /** Deepest existing ancestor to nest under (omitted when the root itself is new). */
  parent?: Entry;
  /** Existing ancestor chain down to `parent` (omitted when the root itself is new). */
  trail?: readonly Entry[];
}

interface PathResult {
  matches: PathMatch[];
  /** Missing suffix to create (either under the deepest matched ancestor or from the root),
   *  when the leaf segment is non-empty and doesn't already exact-match a direct child. */
  create?: PathCreate;
}

interface ResolvePathOpts {
  /** Candidate root threads for the first segment (already filtered for visibility/picker scope). */
  roots: readonly Entry[];
  /** Currently focused thread (used when query starts with `/`, e.g. `#/ideas`). */
  current?: Entry | undefined;
  /** Entries to exclude (e.g. private scope). */
  hidden?: ReadonlySet<Id>;
  /** Single extra entry id to exclude (e.g. the entry currently being edited). */
  exclude?: Id | undefined;
  /** Maximum matches to return. */
  limit?: number;
}

/** Globally addressable by bare name (without a `parent/child` path): explicitly titled, opened as
 *  a pursuit, or a top-level unparented container (legacy areas created before `title`). Plain
 *  bullets filed inside a thread or day buffer stay local until titled or addressed via `/`. */
export function isAddressable(model: Model, entry: Entry): boolean {
  if (entry.deleted || model.buffers.has(entry.id)) return false;
  if (entry.title) return true;
  if (entry.state !== "none") return true;
  return entry.members.size > 0 && entry.filings.size === 0;
}

const MAX_TRAIL_DEPTH = 4;
const MAX_SEGMENT_LEN = 32;

/** Short label for an ancestor segment: explicit titles stay full; long untitled prose is capped. */
export function segmentLabel(entry: Entry): string {
  const t = titleOf(entry);
  if (entry.title || t.length <= MAX_SEGMENT_LEN) return t;
  return `${t.slice(0, MAX_SEGMENT_LEN - 1).trimEnd()}…`;
}

/** Primary (earliest-filed) live non-buffer parent of `entry`, if any. */
function primaryParentOf(model: Model, entry: Entry): Entry | undefined {
  const filings = [...entry.filings.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  for (const f of filings) {
    if (model.buffers.has(f.thread)) continue;
    const p = model.get(f.thread);
    if (p && !p.deleted && titleOf(p).trim()) return p;
  }
  return undefined;
}

/** Ancestor chain `[root, ..., immediateParent]` for `entry`, omitting any ancestor at or above
 *  `stopAt` (the current thread/context so already-visible scope isn't repeated). */
export function ancestorTrail(model: Model, entry: Entry, stopAt?: Id | null): Entry[] {
  if (stopAt && entry.filings.has(stopAt)) return [];
  const trail: Entry[] = [];
  const seen = new Set<Id>([entry.id]);
  let cur = entry;
  while (trail.length < MAX_TRAIL_DEPTH) {
    const parent = primaryParentOf(model, cur);
    if (!parent || seen.has(parent.id) || parent.id === stopAt) break;
    seen.add(parent.id);
    trail.unshift(parent);
    if (stopAt && parent.filings.has(stopAt)) break;
    cur = parent;
  }
  return trail;
}

export interface QualifiedParts {
  /** Ancestor segment labels from root to immediate parent (outermost first). */
  readonly trail: readonly string[];
  /** Leaf (target entry) display label. */
  readonly leaf: string;
}

/** Structured ancestor trail + leaf display label for `entry` outside `context`. */
export function qualifiedParts(model: Model, entry: Entry, context?: Id | null): QualifiedParts {
  const leaf = titleOf(entry) || "(empty)";
  if (!entry.title && leaf.length > 40) return { trail: [], leaf };
  const trail = ancestorTrail(model, entry, context).map(segmentLabel);
  return { trail, leaf };
}

/** Collapse grandparents (2+ ancestors) to `… / immediateParent` for compact inline display. */
export function compactTrailLabel(trail: readonly string[]): string {
  if (trail.length === 0) return "";
  if (trail.length === 1) return trail[0] ?? "";
  return `… / ${trail.at(-1) ?? ""}`;
}

/** Full path-qualified display label (`Context app / agents`, or `Groceries / bulk / spices`). */
export function formatQualifiedTitle({ trail, leaf }: QualifiedParts): string {
  return trail.length ? `${trail.join(" / ")} / ${leaf}` : leaf;
}

interface ChildFilter {
  hidden?: ReadonlySet<Id>;
  exclude?: Id | undefined;
}

/** Direct live, non-buffer, visible children of `parent`. */
function liveChildren(model: Model, parent: Entry, filter?: ChildFilter): Entry[] {
  return model
    .members(parent.id)
    .filter(
      (e) =>
        !e.deleted &&
        !model.buffers.has(e.id) &&
        !filter?.hidden?.has(e.id) &&
        e.id !== filter?.exclude &&
        !!titleOf(e).trim(),
    );
}

/** Match a single path segment against `pool`: exact title first, then word-prefix (if spaced) or
 *  fuzzy score (preferring live threads/titled headings on ties). */
function matchSegment(model: Model, segment: string, pool: readonly Entry[], limit: number): Entry[] {
  const q = segment.trim();
  if (!q) {
    return [...pool]
      .sort((a, b) => {
        const rankA = (a.title ? 2 : 0) + (isThread(a) ? 1 : 0);
        const rankB = (b.title ? 2 : 0) + (isThread(b) ? 1 : 0);
        return rankB - rankA || (a.activeAt < b.activeAt ? 1 : a.activeAt > b.activeAt ? -1 : 0);
      })
      .slice(0, limit);
  }
  const exact = named(model, q, pool);
  const bias = (e: Entry): number => (e.state === "resolved" ? -6 : 0) + (e.title ? 2 : 0) + (isThread(e) ? 1 : 0);
  const rest = q.includes(" ")
    ? pool.filter((e) => startsWords(q, titleOf(e)))
    : fuzzyFilter(pool, q, titleOf, { bias, minScore: 0 }).map((m) => m.item);
  return [...exact, ...rest.filter((e) => !exact.includes(e))].slice(0, limit);
}

interface Branch {
  node: Entry;
  trail: readonly Entry[];
}

function startingBranches(model: Model, first: string, opts: ResolvePathOpts): Branch[] {
  if (!first.trim()) {
    return opts.current ? [{ node: opts.current, trail: [opts.current] }] : [];
  }
  const exact = named(model, first, opts.roots);
  const parents = exact.length ? exact.slice(0, 3) : matchSegment(model, first, opts.roots, 3);
  return parents.map((node) => ({ node, trail: [node] }));
}

function advanceBranches(model: Model, branches: readonly Branch[], segment: string, filter?: ChildFilter): Branch[] {
  const next: Branch[] = [];
  const seen = new Set<Id>();
  for (const b of branches) {
    const kids = liveChildren(model, b.node, filter).filter((e) => !b.trail.some((a) => a.id === e.id));
    for (const child of matchSegment(model, segment, kids, 3)) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      next.push({ node: child, trail: [...b.trail, child] });
    }
  }
  return next.slice(0, 4);
}

interface MiddleWalk {
  branches: Branch[];
  stopped?: { branch: Branch; rest: string[] };
}

function walkMiddle(model: Model, start: Branch[], segments: readonly string[], filter?: ChildFilter): MiddleWalk {
  let branches = start;
  for (let i = 0; i < segments.length; i++) {
    const seg = (segments[i] ?? "").trim();
    if (!seg || !branches.length) return { branches: [] };
    const next = advanceBranches(model, branches, seg, filter);
    if (!next.length) {
      const top = branches[0];
      const rest = segments.slice(i).map((s) => s.trim());
      return top ? { branches: [], stopped: { branch: top, rest } } : { branches: [] };
    }
    branches = next;
  }
  return { branches };
}

function collectLeafMatches(
  model: Model,
  branches: readonly Branch[],
  leaf: string,
  opts: ChildFilter & { limit: number },
): PathMatch[] {
  const matches: PathMatch[] = [];
  const seen = new Set<Id>();
  for (const b of branches) {
    const kids = liveChildren(model, b.node, opts).filter((e) => !b.trail.some((a) => a.id === e.id));
    for (const entry of matchSegment(model, leaf, kids, opts.limit)) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      matches.push({ entry, trail: b.trail });
      if (matches.length >= opts.limit) return matches;
    }
  }
  return matches;
}

function createOffer(
  model: Model,
  top: Branch | undefined,
  leaf: string,
  filter?: ChildFilter,
): PathCreate | undefined {
  if (!top || !leaf) return undefined;
  if (exactMatch(leaf, liveChildren(model, top.node, filter), titleOf)) return undefined;
  return { names: [leaf], parent: top.node, trail: top.trail };
}

interface ParsedPath {
  first: string;
  middle: string[];
  leaf: string;
}

function parsePath(query: string): ParsedPath | null {
  const parts = query.split("/");
  const middle = parts.slice(1, -1).map((s) => s.trim());
  if (middle.some((s) => !s)) return null;
  return { first: (parts[0] ?? "").trim(), middle, leaf: (parts.at(-1) ?? "").trim() };
}

function missingPath(names: string[], branch?: Branch): PathResult {
  const create: PathCreate = branch ? { names, parent: branch.node, trail: branch.trail } : { names };
  return { matches: [], create };
}

function resolveParents(
  model: Model,
  parsed: ParsedPath,
  opts: ResolvePathOpts,
  filter: ChildFilter,
): Branch[] | PathResult {
  const start = startingBranches(model, parsed.first, opts);
  if (!start.length) {
    return parsed.first && parsed.leaf ? missingPath([parsed.first, ...parsed.middle, parsed.leaf]) : { matches: [] };
  }
  const { branches, stopped } = walkMiddle(model, start, parsed.middle, filter);
  if (stopped) {
    return parsed.leaf ? missingPath([...stopped.rest, parsed.leaf], stopped.branch) : { matches: [] };
  }
  return branches.length ? branches : { matches: [] };
}

/** Resolve a `/`-delimited outline path query (e.g. `ctx/id`, `context app/ideas`, `/ideas`,
 *  `ctx/id/sub`) into matching child nodes with their ancestor trails, plus an optional create
 *  offer for any missing suffix (whether 1 leaf or multiple missing segments like `a / b / c`).
 *  Returns `null` if `query` does not contain `/`. */
export function resolvePath(model: Model, query: string, opts: ResolvePathOpts): PathResult | null {
  if (!query.includes("/")) return null;
  const parsed = parsePath(query);
  if (!parsed) return { matches: [] };
  const filter: ChildFilter = { ...(opts.hidden ? { hidden: opts.hidden } : {}), exclude: opts.exclude };
  const parents = resolveParents(model, parsed, opts, filter);
  if (!Array.isArray(parents)) return parents;
  const matches = collectLeafMatches(model, parents, parsed.leaf, { ...filter, limit: opts.limit ?? 8 });
  const create = createOffer(model, parents[0], parsed.leaf, filter);
  return create ? { matches, create } : { matches };
}
