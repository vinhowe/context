// How long a summon takes, one log line each, so a slow one can be pinned down: from the key going
// up (as macOS saw it) to main hearing of it, then to the window being key, then to the page
// having focus, then to the entry box being drawn with the cursor in it (what you see). A stage
// that never comes (the window was already key) shows as "-".

const SETTLE_MS = 5000;

type Stage = "window" | "page" | "drawn";

let pending: { t0: number; heard: number; at: Partial<Record<Stage, number>>; timer: NodeJS.Timeout } | null = null;

const ms = (n: number | undefined): string => (n === undefined ? "-" : `${n.toFixed(0)}ms`);

function finish(): void {
  if (!pending) return;
  const { heard, at, timer } = pending;
  clearTimeout(timer);
  pending = null;
  console.log(
    `[keys] summon: key→main ${ms(heard)}, →window key ${ms(at.window)}, →page focused ${ms(at.page)}, →drawn ${ms(at.drawn)}`,
  );
}

/** A summon starts, `heard` ms after its key. */
export function summonStarted(heard: number): void {
  finish();
  pending = { t0: performance.now(), heard, at: {}, timer: setTimeout(finish, SETTLE_MS) };
}

/** A stage of the summon under way (if any) has come. */
export function summonReached(stage: Stage): void {
  if (!pending || pending.at[stage] !== undefined) return;
  pending.at[stage] = performance.now() - pending.t0;
  if (stage === "drawn") finish();
}
