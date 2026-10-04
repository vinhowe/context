// Where usage is counted from in the window (usage.ts): the view and the selected row, so keys
// whose meaning depends on the row (dd, ↵, x) can be told apart later; clicks on things marked
// use:tally; and sending the counts to main once a minute and when the page goes away.
import type { Feature } from "$shared/features";
import type { Row, View } from "$shared/usage";
import { isDaySection, isPinSection } from "./outline";
import { outline } from "./selection.svelte";
import { configureUsage, flushUsage, used } from "./usage";
import { view } from "./view.svelte";

const SEND_MS = 60_000;

const viewNow = (): View => (view.pins ? "pins" : view.current ? "thread" : view.kind);

function rowNow(): Row | undefined {
  const r = outline.selRow;
  if (!r) return undefined;
  const s = r.depth === 0 ? r.section : null;
  if (s === "pins") return "pins-due";
  if (isPinSection(s)) return "pinned";
  if (isDaySection(s)) return s;
  return r.thread ? "thread" : "entry";
}

/** Count in this window, and send the counts to main; the returned function stops sending. */
export function startUsage(): () => void {
  configureUsage({
    where: () => {
      const row = rowNow();
      return { in: viewNow(), ...(row ? { row } : {}) };
    },
    send: (counts) => {
      window.sidebar.recordUsage(counts);
    },
  });
  const timer = setInterval(flushUsage, SEND_MS);
  window.addEventListener("pagehide", flushUsage);
  return () => {
    clearInterval(timer);
    window.removeEventListener("pagehide", flushUsage);
  };
}

/** use:tally={"click.row"}, or use:tally={[feature, "dblclick"]}: count clicks on this element
 *  (not ones that something inside it kept to itself). */
export function tally(node: HTMLElement, use: Feature | [Feature, "dblclick"]): { destroy: () => void } {
  const [f, type] = typeof use === "string" ? [use, "click"] : use;
  const count = () => {
    used(f, type);
  };
  node.addEventListener(type, count);
  return { destroy: () => node.removeEventListener(type, count) };
}
