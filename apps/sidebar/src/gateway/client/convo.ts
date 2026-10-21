// A conversation as the thread hook is told of it, and what the hook answers Claude Code with.
import { rememberFolder } from "./choose.ts";
import { heldBy, hold, type Held } from "./held.ts";
import { lineage } from "./lineage.ts";

export const HOW =
  'Start a message with #name (a thread, found or made), #"two words", #parent/name, or #/name (inside this session\'s thread).';

export interface Out {
  decision?: "block";
  reason?: string;
  systemMessage?: string;
  hookSpecificOutput?: { hookEventName: "UserPromptSubmit"; suppressOriginalPrompt: boolean };
}

/** One conversation: its session id now, the desktop app's id for it (the same however often
 *  it's resumed, when the app started it), its transcript, and the folder it's in. */
export interface Convo {
  session: string;
  ids: (string | undefined)[];
  transcript: unknown;
  cwd: string | undefined;
}

export const block = (reason: string, quiet = false): Out => ({
  decision: "block",
  reason,
  ...(quiet ? { hookSpecificOutput: { hookEventName: "UserPromptSubmit", suppressOriginalPrompt: true } } : {}),
});

/** The thread this conversation is in: as this session, as the app's conversation, or as a
 *  session it was before it was resumed. */
export function heldFor(cv: Convo): Held | undefined {
  for (const id of [...cv.ids, ...lineage(cv.transcript, cv.session).before]) {
    const h = heldBy(id);
    if (h) return h;
  }
  return undefined;
}

/** The conversation is in `held`'s thread, and so is its folder, last. */
export function settle(cv: Convo, held: Held): void {
  hold(cv.ids, held);
  rememberFolder(cv.cwd, held);
}
