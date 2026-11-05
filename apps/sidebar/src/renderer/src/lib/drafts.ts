// What's being written, kept on this device as it's typed, so nothing typed is lost: the entry
// box's draft in each place (a thread, or no thread), its text and its choices (threads, stance,
// pin), so going to another thread puts it aside and coming back brings it back; and an entry (or
// a thread's notes) being edited in place. Cleared when it's sent, saved or let go. On the next
// start, a leftover edit (the app quit, or crashed, mid-edit) is saved as written (signals.ts).
// Writing windows save to the log as they go (writing/), so they need none of this.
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
  /** #today: on today's plan once sent. */
  today?: boolean;
}

/** The entry box's draft in one place. */
export interface BoxDraft {
  text: string;
  compose: ComposeDraft;
}

/** Where the entry box's one draft from before drafts were kept by place is: the first place the
 *  box opens in takes it. */
const BEFORE = "";

interface Drafts {
  boxes: Record<string, BoxDraft>;
  edit?: EditDraft;
}

const NO_CHOICES: ComposeDraft = { extra: [], stance: null, pin: null };

function composeOf(v: unknown): ComposeDraft {
  if (typeof v !== "object" || v === null) return NO_CHOICES;
  const c = v as Record<string, unknown>;
  const extra = Array.isArray(c.extra) ? c.extra.filter((x): x is string => typeof x === "string") : [];
  const stance = typeof c.stance === "number" ? c.stance : null;
  return { extra, stance, pin: typeof c.pin === "string" ? c.pin : null, ...(c.today === true ? { today: true } : {}) };
}

function boxOfData(v: unknown): BoxDraft | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const b = v as Record<string, unknown>;
  return { text: typeof b.text === "string" ? b.text : "", compose: composeOf(b.compose) };
}

function boxesOf(d: Record<string, unknown>): Record<string, BoxDraft> {
  const out: Record<string, BoxDraft> = {};
  const boxes = typeof d.boxes === "object" && d.boxes !== null ? (d.boxes as Record<string, unknown>) : {};
  for (const [place, v] of Object.entries(boxes)) {
    const b = boxOfData(v);
    if (b) out[place] = b;
  }
  // (One draft for all, from before they were kept by place.)
  if (typeof d.composer === "string" || d.compose) {
    out[BEFORE] ??= { text: typeof d.composer === "string" ? d.composer : "", compose: composeOf(d.compose) };
  }
  return out;
}

function read(): Drafts {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (typeof v !== "object" || v === null) return { boxes: {} };
    const d = v as Record<string, unknown>;
    const e = d.edit as Record<string, unknown> | undefined;
    return {
      boxes: boxesOf(d),
      ...(e && typeof e.id === "string" && typeof e.text === "string" ? { edit: { id: e.id, text: e.text } } : {}),
    };
  } catch {
    return { boxes: {} };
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

const isEmpty = (b: BoxDraft): boolean =>
  !b.text && !b.compose.extra.length && b.compose.stance === null && b.compose.pin === null && !b.compose.today;

/** The entry box's draft in `place`, changed (with nothing in it, none is kept). The draft from
 *  before drafts were kept by place goes once a place has its own. */
function putBox(place: string, change: (b: BoxDraft) => BoxDraft): void {
  write(({ boxes, ...rest }) => {
    const others = Object.fromEntries(Object.entries(boxes).filter(([p]) => p !== place && p !== BEFORE));
    const b = change(boxes[place] ?? boxes[BEFORE] ?? { text: "", compose: NO_CHOICES });
    return { ...rest, boxes: isEmpty(b) ? others : { ...others, [place]: b } };
  });
}

/** The entry box's text in `place`, as typed: kept after a pause (`now`: at once). */
export function keepBoxText(place: string, text: string, now = false): void {
  const put = (): void => {
    putBox(place, (b) => ({ ...b, text }));
  };
  if (now) {
    clearTimeout(timers.get(`box:${place}`));
    put();
  } else soon(`box:${place}`, put);
}

/** The entry box's choices in `place` (threads, stance, pin). */
export function keepBoxChoices(place: string, compose: ComposeDraft): void {
  putBox(place, (b) => ({ ...b, compose }));
}

/** The entry box's draft in `place`, if one was kept (else the one from before drafts were kept
 *  by place, if there is one). */
export function boxOf(place: string): BoxDraft | undefined {
  const { boxes } = read();
  return boxes[place] ?? boxes[BEFORE];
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
