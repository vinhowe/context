// Today's sections (and the threads view's, and the pins view's groups), folded or not: a folded
// section keeps its heading, with how much is in it, and shows nothing else until it's opened (a
// click on the heading or its chip, zf in it, zR for all). Kept on this device (a way of seeing,
// so localStorage, not the log).
import type { Section, TopSection } from "./outline";

const KEY = "sidebar.foldedSections";

function load(): Section[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((s): s is Section => typeof s === "string") : [];
  } catch {
    return [];
  }
}

class Folds {
  folded = $state<Section[]>(load());

  has(s: Section | null): boolean {
    return s !== null && this.folded.includes(s);
  }

  set(s: Section, fold: boolean): void {
    this.folded = fold ? [...new Set([...this.folded, s])] : this.folded.filter((x) => x !== s);
    try {
      localStorage.setItem(KEY, JSON.stringify(this.folded));
    } catch {
      /* kept for this session only */
    }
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
