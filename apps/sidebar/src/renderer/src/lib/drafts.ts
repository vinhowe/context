// What's being written, kept on this device as it's typed, so nothing typed is lost: the entry
// box's text and its choices (threads, stance, pin), and an entry (or a thread's notes) being
// edited in place. Cleared when it's sent,
// saved or let go. On the next start, a leftover edit (the app quit, or crashed, mid-edit) is
// saved as written, and the entry box gets its text back (signals.ts). Writing windows save to
// the log as they go (writing/), so they need none of this.
import type { Id } from "$shared/model";

const KEY = "sidebar.drafts";
/** Typing waits this long (ms) before it's kept: a pause, not every key. */
const PAUSE_MS = 300;

/** An edit in place, as typed so far. */
export interface EditDraft {
  id: Id;
  text: string;
}

/** The entry box's choices beyond its text: more threads, a stance, a pin's term. */
export interface ComposeDraft {
  extra: Id[];
  stance: number | null;
  pin: string | null;
}

interface Drafts {
  composer?: string;
  compose?: ComposeDraft;
  edit?: EditDraft;
}

function composeOf(v: unknown): ComposeDraft | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const c = v as Record<string, unknown>;
  const extra = Array.isArray(c.extra) ? c.extra.filter((x): x is string => typeof x === "string") : [];
  const stance = typeof c.stance === "number" ? c.stance : null;
  return { extra, stance, pin: typeof c.pin === "string" ? c.pin : null };
}

function read(): Drafts {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (typeof v !== "object" || v === null) return {};
    const d = v as Record<string, unknown>;
    const e = d.edit as Record<string, unknown> | undefined;
    return {
      ...(typeof d.composer === "string" ? { composer: d.composer } : {}),
      ...(composeOf(d.compose) ? { compose: composeOf(d.compose) } : {}),
      ...(e && typeof e.id === "string" && typeof e.text === "string" ? { edit: { id: e.id, text: e.text } } : {}),
    };
  } catch {
    return {};
  }
}

function write(change: (d: Drafts) => Drafts): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(change(read())));
  } catch {
    /* kept for this session only */
  }
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** `run` after a pause in typing (each `what` waits on its own). */
function soon(what: string, run: () => void): void {
  clearTimeout(timers.get(what));
  timers.set(what, setTimeout(run, PAUSE_MS));
}

/** The entry box's text as typed ("" clears it). */
export function keepComposer(text: string): void {
  soon("composer", () => {
    write(({ composer: _, ...rest }) => (text ? { ...rest, composer: text } : rest));
  });
}

/** The entry box's choices as they are now (threads, stance, pin). */
export function keepCompose(c: ComposeDraft): void {
  write((d) => ({ ...d, compose: c }));
}

/** An edit in place, as typed so far (null: saved or let go). */
export function keepEdit(edit: EditDraft | null): void {
  if (!edit) clearTimeout(timers.get("edit"));
  const put = () => {
    write(({ edit: _, ...rest }) => (edit ? { ...rest, edit } : rest));
  };
  if (edit) soon("edit", put);
  else put();
}

/** What was left from last time (read once, at start). */
export const leftOver = (): Drafts => read();
