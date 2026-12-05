// Glance's sections (and the threads view's, and the pins view's groups), folded or not: a
// folded section keeps its heading, saying how much is in it, and shows nothing else until it's
// opened (a click on the heading or its chip, l, za, zR for all). Glance's are as they were left
// until you arrive there again, when the week and the day are open and the rest folded
// (glance.ts); the others are kept on this device (a way of seeing, so localStorage, not the log).
import { FOLDED_ON_ARRIVAL } from "./glance";
import { isDaySection, type Section, type TopSection } from "./outline";

const KEY = "sidebar.foldedSections";

function load(key: string): Section[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    const all = Array.isArray(v) ? v.filter((s): s is Section => typeof s === "string") : [];
    return all.filter((s) => !isDaySection(s) && s !== "links");
  } catch {
    return [];
  }
}

function keep(key: string, list: Section[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    /* kept for this session only */
  }
}

class Folds {
  private shut = $state<Section[]>(load(KEY));
  private glance = $state<Section[]>([...FOLDED_ON_ARRIVAL]);
  /** Linked from starts folded on thread arrival so a thread opens cleanly to its curated outline. */
  private linksFolded = $state(true);

  /** Every folded section. */
  get folded(): Section[] {
    return [...this.shut, ...this.glance, ...(this.linksFolded ? (["links"] as const) : [])];
  }

  has(s: Section | null): boolean {
    return s !== null && this.folded.includes(s);
  }

  set(s: Section, fold: boolean): void {
    const add = (list: Section[]) => (fold ? [...new Set([...list, s])] : list.filter((x) => x !== s));
    if (s === "links") {
      this.linksFolded = fold;
      return;
    }
    if (isDaySection(s)) {
      this.glance = add(this.glance);
      return;
    }
    this.shut = add(this.shut);
    keep(KEY, this.shut);
  }

  /** Arriving at glance: the week and the day open, the rest folded. */
  arrive(): void {
    this.glance = [...FOLDED_ON_ARRIVAL];
  }

  /** Arriving in a thread: Linked from folded so the curated outline comes first. */
  arriveThread(): void {
    this.linksFolded = true;
  }
}

export const folds = new Folds();

/** The sections with the folded ones' entries left out, and how many each folded one holds. */
export function foldedTop(
  top: readonly TopSection[],
  folded: readonly Section[],
): { sections: TopSection[]; counts: Partial<Record<Section, number>> } {
  const counts: Partial<Record<Section, number>> = {};
  const sections = top.map((s) => {
    if (!folded.includes(s.section)) return s;
    counts[s.section] = s.entries.length + (s.quiet?.length ?? 0);
    return { ...s, entries: [], quiet: [] };
  });
  return { sections, counts };
}
