// The kernel's vocabulary: the facts the log records. (The projection: model.ts.)
//
// Everything is an entry. A thread is just an entry that other entries are filed into (or that
// you've opened as a pursuit, or focused). Its title is the first line of its text; the rest is
// its body. Events never carry prose beyond the text of the entry they create or edit.
//
// Readers tolerate the unexpected: unknown event types and events naming unknown entries are
// skipped, never fatal, so older clients survive newer logs.

export type Id = string;
export type Stance = 1 | 2 | 3 | 4 | 5;
export type Outcome = "done" | "let_go";

export interface AgentSessionRef {
  environmentId: string;
  threadId: string;
}

export interface Attachment {
  kind: "image";
  /** sha256 of the bytes; the file lives in the asset store as `<sha>.<ext>`. */
  sha: string;
  ext: string;
  width?: number;
  height?: number;
}

/** Event payloads, keyed by type. Names are present tense. */
export interface EventData {
  create: { entry: Id; text: string; attachments?: Attachment[] };
  edit: { entry: Id; text: string };
  /** A short name for it, apart from its text (docs/outliner.md); null: none, its first line. */
  title: { entry: Id; title: string | null };
  /** `day`: what it's about is that day (words about a day, written the next morning, say). */
  file: { entry: Id; thread: Id; day?: string };
  unfile: { entry: Id; thread: Id };
  /** A thread, open (made so, or :open, a finished one taken up again). */
  open: { entry: Id };
  resolve: { entry: Id; outcome: Outcome };
  /** Crossed off where it's filed (a list's item got, something on the reading list read): done
   *  as an item, still an entry, not a thread; on false, not any more. */
  cross: { entry: Id; on: boolean };
  /** Take an entry out of every view (its facts stay in the log); `restore` brings it back.
   *  This is how creating something is undone. */
  delete: { entry: Id };
  restore: { entry: Id };

  // ---- planning. A `day` is a local date ("2026-10-03"), stored as written, so a device in
  // another time zone can't move it; a day starts at 4am (late nights belong to the day they
  // began). For each entry and day, the latest commit/decline/uncommit is the choice, and the
  // latest mark is the outcome.

  /** On that day's plan. `limit`: minutes, a bounded bet; `at`: "HH:MM"; `aim`: an entry saying
   *  what done means that day (an ordinary entry, usually filed in this one); `part`: the part of
   *  the day it's for ("morning", "afternoon", "evening": where they start is `divide`'s); `with`:
   *  the item it's planned alongside. Committing again updates them. */
  commit: { entry: Id; day: string; limit?: number; at?: string; aim?: Id; part?: string; with?: Id };

  /** "Not that day", for something that was suggested. */
  decline: { entry: Id; day: string };
  /** Neither on nor off that day's plan any more. `off`: taken off it to come back to (the phone's
   *  drawer keeps it under Taken off); otherwise just off it (undone, say). */
  uncommit: { entry: Id; day: string; off?: boolean };
  /** How a day's commitment went; null clears it. Marking something not on the plan doesn't
   *  plan it: the app commits it first, in the same batch. `at`: when it was done ("HH:MM", the
   *  phone says); `early`: done ahead of its time, so it took none of the day's. */
  mark: { entry: Id; day: string; outcome: DayOutcome | null; at?: string; early?: boolean };
  /** Out of the way until `opens` (a day), when it's suggested again; null: no longer waiting. */
  schedule: { entry: Id; opens: string | null };
  /** A day's plan in order, as the phone lays it out (arrange.ts): untimed items follow the one
   *  before them. The latest stands; plans made since that it doesn't name follow it. */
  arrange: { day: string; order: Id[] };
  /** A thread's entries in your order (threadorder.ts): the latest stands whole; entries it doesn't
   *  name follow it as they were written; empty: as written again. */
  order: { thread: Id; order: Id[] };
  /** Where the parts of the day start ("HH:MM"), and when it ends, from that day on, until another
   *  says otherwise: an earlier day keeps its own (arrange.ts). */
  divide: { from: string; morning: string; afternoon: string; evening: string; end: string };

  /** Pinned in that thread (null: overall) until `until` (a day), then due; null: always.
   *  Pinning again renews it or changes the term. */
  pin: { entry: Id; thread: Id | null; until: string | null };
  unpin: { entry: Id; thread: Id | null };

  // ---- tasks (tasks.ts): the only tracking (W11 to W14). Stretches of attention, several current
  // at once or none; a row of the day's plan runs while a task named by it is current. Each says
  // when (`at`, an ISO time; else when it was said): how a task is from then on, the later said
  // over the earlier, so it can be said after the fact ("I stopped at 4").

  /** Starting something else: a new task, the only current one from `at` (`alongside`: it joins
   *  those current instead). `color`: its place in the task palette; `from`: the thread you were
   *  in, if any; `name`: the entry that names it, said with it (a row started that had no task:
   *  one fact, so one undo). */
  task: { color: number; from: Id | null; at?: string; alongside?: boolean; name?: Id };
  /** Back to a task, the only current one from `at` (with none: out of tasks altogether);
   *  `alongside`: it joins those current instead. */
  back: { task?: Id; at?: string; alongside?: boolean };
  /** That task is no longer current from `at`; the others stay. */
  leave: { task: Id; at?: string };
  /** A task's name: an entry written for it. */
  name: { task: Id; entry: Id };
  /** A task out of every view (off the stack, out of the picker); its facts stay in the log. */
  drop: { task: Id };

  /** A thread said to be private (or not any more): out of sight from everywhere but itself. */
  private: { thread: Id; on: boolean };

  /** An entry's stance, wherever it's filed (feel.ts; 4 and 5 make a loose capture "hot"). */
  feel: { entry: Id; stance: Stance | null };

  /** A sitting's choices between a thread's entries, each `[preferred, other]` as positions in
   *  `items` (flat: picks[0] over picks[1], picks[2] over picks[3], …), so a choice costs a few
   *  bytes. Scores are worked out from these, never stored. */
  compare: { thread: Id; items: Id[]; picks: number[] };

  // ---- intentions (docs/intentions.md): challenges and coming back to them (challenge.ts,
  // report.ts), and the week's aims (weeks.ts).

  /** How it'll feel, said before trying it: an entry with one is a challenge. Per entry, the
   *  latest stands; empty: none. */
  predict: { entry: Id; words: string };
  /** How it went that day, in your words, beside it (its text is never touched), and whether it
   *  went as predicted, if said. Per entry and day, the latest stands whole; empty words: none
   *  that day. */
  report: { entry: Id; day: string; words: string; matched?: Matched };
  /** Ask about it at `at` (an ISO time); null: not any more. Per entry, the latest stands; the
   *  device that said it is the one that asks. A report says null with it. */
  remind: { entry: Id; at: string | null };
  /** That thread is the buffer for a day ("2026-11-08"), a week (its Sunday's date) or a month
   *  ("2026-11") (buffers.ts; the user, 2026-11-08: "I need, basically, buffers"): its notes are
   *  free text, what's filed in it the queue. Written with its thread, the first time anything's
   *  written in it. Per span and `of`, the latest stands; null: none. */
  buffer: { thread: Id | null; span: "day" | "week" | "month"; of: string };
  /** A to-do: x ticks it on a day it's on, and it counts toward the day's done (todos.ts); off: a
   *  plain line, as every line is until it's made one. Per entry, the latest stands. */
  todo: { entry: Id; on: boolean };

  // ---- due (due.ts, docs/due.md): when something has to be done, in your word.

  /** It's due that day ("YYYY-MM-DD", a plan's day), and you'd start `lead` whole days before
   *  (three unless said); no day: only a lead (once said of a Canvas item); a null day: not due any
   *  more. The latest said stands whole. */
  due: { entry: Id; day?: string | null; lead?: number };
  /** An agent session linked to this entry (agents.ts); null clears the link. Per entry, the latest stands. */
  agent: { entry: Id; session: AgentSessionRef | null };
}

/** How a day's line went (slipped: from earlier logs, a habit not kept). */
export type DayOutcome = "done" | "skipped" | "slipped";
/** Whether a challenge went as predicted. */
export type Matched = "yes" | "partly" | "no";

export type EventType = keyof EventData;

export interface Envelope<K extends EventType = EventType> {
  id: string;
  type: K;
  /** When it was recorded (ISO-8601). */
  at: string;
  /** Who wrote it: "you", or an extension/agent name. */
  actor: string;
  device: string;
  data: EventData[K];
}

export type Ev = { [K in EventType]: Envelope<K> }[EventType];
/** What clients submit; the log stamps id/v/at/actor/device. */
export type Draft = { [K in EventType]: { type: K; data: EventData[K] } }[EventType];
