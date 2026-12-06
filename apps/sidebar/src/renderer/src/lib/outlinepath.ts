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

interface PathResult {
  matches: PathMatch[];
  /** Best resolved parent for creating a missing leaf child, if the leaf segment is non-empty
   *  and doesn't already exact-match a direct child of that parent. */
  create?: { name: string; parent: Entry; trail: readonly Entry[] };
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

/** Primary live non-buffer parent of a local (non-addressable) child, if any. */
export function localParentOf(model: Model, entry: Entry): Entry | undefined {
  if (isAddressable(model, entry)) return undefined;
  const filings = [...entry.filings.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  for (const f of filings) {
    if (model.buffers.has(f.thread)) continue;
    const p = model.get(f.thread);
    if (p && !p.deleted) return p;
  }
  return undefined;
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

function walkMiddle(model: Model, start: Branch[], segments: readonly string[], filter?: ChildFilter): Branch[] {
  let branches = start;
  for (const seg of segments) {
    if (!seg.trim() || !branches.length) return [];
    branches = advanceBranches(model, branches, seg, filter);
  }
  return branches;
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

function createOffer(model: Model, top: Branch | undefined, leaf: string, filter?: ChildFilter): PathResult["create"] {
  if (!top || !leaf) return undefined;
  if (exactMatch(leaf, liveChildren(model, top.node, filter), titleOf)) return undefined;
  return { name: leaf, parent: top.node, trail: top.trail };
}

/** Resolve a `/`-delimited outline path query (e.g. `ctx/id`, `context app/ideas`, `/ideas`,
 *  `ctx/id/sub`) into matching child nodes with their ancestor trails, plus an optional create
 *  offer under the top-ranked parent. Returns `null` if `query` does not contain `/`. */
export function resolvePath(model: Model, query: string, opts: ResolvePathOpts): PathResult | null {
  if (!query.includes("/")) return null;
  const parts = query.split("/");
  const leaf = (parts.at(-1) ?? "").trim();
  const filter: ChildFilter = { ...(opts.hidden ? { hidden: opts.hidden } : {}), exclude: opts.exclude };
  const branches = walkMiddle(model, startingBranches(model, parts[0] ?? "", opts), parts.slice(1, -1), filter);
  if (!branches.length) return { matches: [] };
  const matches = collectLeafMatches(model, branches, leaf, { ...filter, limit: opts.limit ?? 8 });
  const create = createOffer(model, branches[0], leaf, filter);
  return create ? { matches, create } : { matches };
}
