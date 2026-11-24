// The outline's undo/redo: a linear stack of actions for this session. Each step keeps the
// batch it appended and that batch's inverse (computed before it applied). Undo appends the
// inverse; redo appends the inverse's inverse. Nothing in the log is ever removed or rewritten.
import { inverseOf, isUndoable } from "$shared/undo";
import type { Draft } from "$shared/model";
import { store } from "./store.svelte";

interface Step {
  label: string;
  applied: Draft[];
  inverse: Draft[] | null;
}

const LIMIT = 500;
const undoStack: Step[] = [];
const redoStack: Step[] = [];

function push(stack: Step[], step: Step): void {
  stack.push(step);
  if (stack.length > LIMIT) stack.shift();
}

/** Append an action, remembering how to take it back. `tasks`: its task facts are a row started or
 *  stopped (W14), so undo takes them back; otherwise they're moving around, and aren't. Applied
 *  here at once (store.svelte.ts), so it resolves at once: nothing after it waits for main. */
export function perform(label: string, drafts: Draft[], { tasks = false } = {}): Promise<string[]> {
  const undoable = isUndoable(drafts, { tasks });
  const inverse = undoable ? inverseOf(drafts, store.model) : [];
  const ids = store.append(drafts);
  if (undoable) {
    push(undoStack, { label, applied: drafts, inverse });
    redoStack.length = 0;
  }
  return Promise.resolve(ids);
}

/** Record an action something else already appended (e.g. a capture made by the main process). */
export function record(label: string, applied: Draft[], inverse: Draft[]): void {
  push(undoStack, { label, applied, inverse });
  redoStack.length = 0;
}

function step(from: Step[], to: Step[]): Promise<{ label: string } | { blocked: string } | null> {
  const s = from.pop();
  if (!s) return Promise.resolve(null);
  if (!s.inverse) return Promise.resolve({ blocked: s.label });
  const back = inverseOf(s.inverse, store.model);
  store.append(s.inverse);
  push(to, { label: s.label, applied: s.inverse, inverse: back });
  return Promise.resolve({ label: s.label });
}

export const undo = () => step(undoStack, redoStack);
export const redo = () => step(redoStack, undoStack);
