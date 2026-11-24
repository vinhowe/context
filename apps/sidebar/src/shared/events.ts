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
  /** (`stance`: from earlier logs only; it's the entry's, feel.ts. New ones say feel.) */
  /** `day`: what it's about is that day (words about a habit's day, written the next morning, say). */
  file: { entry: Id; thread: Id; stance?: Stance; day?: string };
  unfile: { entry: Id; thread: Id };
  /** From earlier logs: a stance said from a thread, the entry's all the same (feel.ts). New
   *  ones say feel. */
  restance: { entry: Id; thread: Id; stance: Stance | null };
  /** A thread, open (made so, or :open, a finished one taken up again). `on: false`, from earlier
   *  logs, kept one "out of planning"; that's gone (2026-11-23) and it reads as open. */
  open: { entry: Id; on?: boolean };
  resolve: { entry: Id; outcome: Outcome };
  /** Crossed off where it's filed (a list's item got, something on the reading list read): done
   *  as an item, still an entry, not a thread; on false, not any more. */
  cross: { entry: Id; on: boolean };
  /** Standard tier: which thread you're in. Sessions and the MRU stack derive from these.
   *  Focus is the person's, not the device's: a focus from any device moves you. */
  focus: { thread: Id };
  /** Leaving a thread without entering another: you're in no thread until the next focus.
   *  `reason: "idle"` when the machine sat idle/asleep/locked; `since` is when you actually left.
   *  `reason: "yield"` when the sidebar gave up the keyboard (the visit is over: the-model.md). */
  unfocus: { thread: Id; reason?: "idle" | "yield"; since?: string };
  /** Take an entry out of every view (its facts stay in the log); `restore` brings it back.
   *  This is how creating something is undone. */
  delete: { entry: Id };
  restore: { entry: Id };
  /** Focus tracking on/off, for every device: on, going to a thread records a focus; off, it
   *  only changes what that device shows. (Read by nothing since 2026-11-23: the sidebar records no
   *  focus by itself now.) */
  track: { on: boolean };

  // ---- planning. A `day` is a local date ("2026-10-03"), stored as written, so a device in
  // another time zone can't move it; a day starts at 4am (late nights belong to the day they
  // began). For each entry and day, the latest commit/decline/uncommit is the choice, and the
  // latest mark is the outcome.

  /** On that day's plan. `limit`: minutes, a bounded bet (filled by time focused in the thread);
   *  `at`: "HH:MM"; `aim`: an entry saying what done means that day (an ordinary entry, usually
   *  filed in this one); `part`: the part of the day it's for ("morning", "afternoon",
   *  "evening": where they start is `divide`'s); `app`: from earlier logs, a break (now a fact
   *  of its own: `break`), whose entry was the break's own, its why or else the app's name;
   *  `into`: minutes into the item before it in the day's order (a break in the middle of a task:
   *  the phone shows the task in parts around it); `with`: the item it's planned alongside (W10,
   *  together.ts: laid out with it, sharing the clock, and started with it). Committing again
   *  updates them. */
  commit: {
    entry: Id;
    day: string;
    limit?: number;
    at?: string;
    aim?: Id;
    part?: string;
    app?: string;
    into?: number;
    with?: Id;
    /** Taken on as a habit (habits.ts): kept rather than done, never a row in the day's order. */
    habit?: boolean;
  };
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

  // ---- breaks (breaks.ts): time for an app, a fact of its own, with no entry and no thread. In a
  // day's order like a plan's item (`arrange` names it by its id), it stands for time in the plan.

  /** A break, all of it: each says it whole, and the latest for its id stands. `id`: its own,
   *  unique in the log; `app`: the app's name, as you call it (the phone unlocks the limited app
   *  of that name, case aside, while it lasts; a name it doesn't limit is time all the same);
   *  `minutes`: how long (at least 15: Screen Time can't time less); `at`: when it started
   *  ("HH:MM"; until then it comes up in its order, when what's ahead of it is done); `into`:
   *  minutes into the item before it in the order (a break in the middle of a task); `why`: a few
   *  words, if said; `ended`: when it was ended early ("HH:MM"; otherwise it's over at `at` plus
   *  its minutes). */
  break: {
    id: Id;
    day: string;
    app: string;
    minutes: number;
    at?: string;
    into?: number;
    why?: string;
    ended?: string;
  };
  /** A break taken off its day (a `break` for it again puts it back). */
  unbreak: { id: Id };

  // ---- working on the plan (work.ts, working.ts, docs/working-on-the-plan.md): what's left of a
  // row, said. (A row runs while a task named by it is current: the tasks' facts, below, W11.)

  /** What's left of it, in minutes of work, as of `at` ("HH:MM" of that day); null: as planned
   *  again (its length, less what it's run). */
  estimate: { entry: Id; day: string; left: number | null; at: string };

  // ---- pins. An entry held up as part of what a thread means to you now (as filed there), or
  // with no thread, overall: above any one pursuit. Pins ask to be looked at again rather than
  // lasting by default: at the end of their term they're due (still pinned) until renewed,
  // rewritten and renewed, or unpinned.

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

  // ---- something waiting on you in a thread: a watched page that changed (Context says). (Read by
  // nothing since 2026-11-23: the tasks' row that showed it went with the sidebar's time tracking.)
  // (Claude Code sessions said so too, "reply" and "answer", until the user dropped it, 2026-10-21:
  // those facts were taken out of the log.)

  /** Something waiting on you in that thread from `at` (ISO; else when it was said). `from`: what
   *  ("Example streams"); `for`: "news" (something changed for you to see); null: not any more.
   *  `about`: the entry that says what, if one does. The latest for its `from` stands; going to the
   *  thread ends it too. */
  wait: { from: string; thread: Id; for: "news" | null; about?: Id; at?: string };

  // ---- looks (looks.ts): time spent on an app, seen, not planned (a break is planned).

  /** Time spent on an app (a site, on a computer: Context, the Chrome extension, sees it while
   *  its tab is in front and something's happening), from `from` to `to` (ISO). Said when it
   *  starts, again every minute while it goes on, and when it ends: the latest for its `id` stands,
   *  and one not said again within two minutes ended at its `to`. `over`: said as it ends (else it's
   *  going on, until two minutes pass unsaid). `app`: as breaks name apps ("X", "YouTube"). Never a
   *  thread. */
  look: { id: Id; app: string; from: string; to: string; over?: boolean };

  // ---- privacy (privacy.ts)

  /** A thread said to be private (or not any more): out of sight from everywhere but itself. */
  private: { thread: Id; on: boolean };

  /** An entry's stance, wherever it's filed (feel.ts; 4 and 5 make a loose capture "hot"). */
  feel: { entry: Id; stance: Stance | null };

  // ---- habits (habits.ts): kept rather than done. From a day on, until another word from a later
  // day: an earlier day keeps its own.

  /** A habit from that day on, asking every day or every week (a week runs Sunday to Saturday);
   *  null: not a habit from then on. */
  habit: { entry: Id; from: string; per: "day" | "week" | null };
  /** Taken on for every day from that day, until a day (null: for good): a standing commitment, so
   *  it isn't taken on each morning, and it's kept unless you say. */
  stand: { entry: Id; from: string; until: string | null };
  /** Day by day again, from that day. */
  withdraw: { entry: Id; from: string };
  /** A day reviewed (a habit taken on and not marked was kept, and you said so); on false, not
   *  after all. */
  close: { day: string; on?: boolean };

  // ---- Canvas: what the school's Canvas said, in its own words, and what you made of it. In the log,
  // read by nothing since 2026-11-10 (the user: "drop the canvas integration entirely").

  /** What Canvas says of one of your items now (written only by the Canvas sync, actor "canvas":
   *  the hub refuses it from anyone else). `item`: Canvas's kind and id ("assignment-1472697");
   *  `due`: your due time there (ISO), if it has one; `gone`: no longer on Canvas. */
  canvas: {
    item: string;
    course: string;
    courseName: string;
    title: string;
    due: string | null;
    url: string;
    submitted: boolean;
    gone?: true;
  };
  /** That entry is yours for that Canvas item ("course-35462": for that course), taken up when you
   *  first acted on it. */
  take: { item: string; entry: Id };
  /** A course's items out of sight (on false: back). */
  mute: { course: string; on: boolean };

  // ---- comparing (ranking.ts, docs/compare.md): "this or that?" within a list.

  /** A sitting's choices between a thread's entries, each `[preferred, other]` as positions in
   *  `items` (flat: picks[0] over picks[1], picks[2] over picks[3], …), so a choice costs a few
   *  bytes. Scores are worked out from these, never stored. */
  compare: { thread: Id; items: Id[]; picks: number[] };

  // ---- intentions (docs/intentions.md): challenges and coming back to them (challenge.ts,
  // report.ts), and the week's aims (weeks.ts).

  /** Cohered for that day: the cards' record (2026-10-28 to 11-05), kept in the log, read by
   *  nothing and never written now (a challenge took its place). */
  cohere: { entry: Id; day: string; off?: true };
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
  /** On the week: an aim for the week starting that Sunday (`week`, its date), with a rough length
   *  if said; `off`: not on it any more. The phone's, until 2026-11-08: in the log, read and
   *  written by nothing now (a week's aims are what's in its buffer, below). */
  intend: { entry: Id; week: string; minutes?: number; off?: boolean };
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
}

/** For a habit, done is kept; slipped is not kept (skipped, on purpose, isn't a slip). */
export type DayOutcome = "done" | "skipped" | "slipped";
/** Whether a challenge went as predicted. */
export type Matched = "yes" | "partly" | "no";

export type EventType = keyof EventData;

export interface Envelope<K extends EventType = EventType> {
  id: string;
  type: K;
  /** Schema version of this event's payload. */
  v: 1;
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
