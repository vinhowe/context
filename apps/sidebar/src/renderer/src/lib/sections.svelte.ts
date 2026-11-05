// Today's sections (and the threads view's, and the pins view's groups), folded or not: a folded
// section keeps its heading, with how much is in it, and shows nothing else until it's opened (a
// click on the heading or its chip, zf in it, zR for all). Done and From yesterday start folded,
// until they're opened.
// Kept on this device (a way of seeing, so localStorage, not the log).
import type { Section, TopSection } from "./outline";

const KEY = "sidebar.foldedSections";
const OPENED = "sidebar.openedSections";
/** Folded until they're opened: what's done today (it's out of the way of what's left), and what
 *  yesterday left open (an offer, not part of today: the user, 2026-11-05). */
const FOLDED_FIRST: readonly Section[] = ["done", "yesterday"];

function load(key: string): Section[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((s): s is Section => typeof s === "string") : [];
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
  private opened = $state<Section[]>(load(OPENED));

  /** Every folded section. */
  get folded(): Section[] {
    return [...this.shut, ...FOLDED_FIRST.filter((s) => !this.opened.includes(s))];
  }

  has(s: Section | null): boolean {
    return s !== null && this.folded.includes(s);
  }

  set(s: Section, fold: boolean): void {
    if (FOLDED_FIRST.includes(s)) {
      this.opened = fold ? this.opened.filter((x) => x !== s) : [...new Set([...this.opened, s])];
      keep(OPENED, this.opened);
      return;
    }
    this.shut = fold ? [...new Set([...this.shut, s])] : this.shut.filter((x) => x !== s);
    keep(KEY, this.shut);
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
