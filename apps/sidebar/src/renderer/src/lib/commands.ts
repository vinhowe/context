// The command line (:). Each command is a row: the names it answers to, and what it does with
// the rest of the line.
import { titleOf, type Entry, type Id } from "$shared/model";
import { popOut } from "./popout";
import {
  openAgentForSelected,
  openCanvas,
  openContext,
  openIssues,
  openOutliner,
  openVerify,
} from "./context-window.svelte";
import { renaming } from "$shared/titles";
import type { Feature } from "$shared/features";
import { exactMatch } from "$shared/fuzzy";
import { commandWord } from "$shared/usage";
import * as act from "./actions";
import { capture } from "./changes";
import { openIn, openSwitcher } from "./pickers";
import { byName } from "$shared/names";
import { pinCommand, unpinCommand } from "./pinkeys";
import { deferCommand } from "./daykeys";
import { predictCommand } from "./challengekeys";
import { todayCommand } from "./todaykeys";
import { byTimeCommand } from "./orderkeys";
import { openCommand } from "./openkeys";
import { dueCommand, leadCommand } from "./duekeys";
import { togglePlain } from "./mdmode.svelte";
import { flash, setLayout, ui, type Switch } from "./ui.svelte";
import { store } from "./store.svelte";
import { used } from "./usage";
import { createAndGo, leave, switchTo, view } from "./view.svelte";
import { threadsForIn, toggleInAll } from "./parents";

/** What the line was opened for: c, >, X and P open it on a line about an entry (P: as filed in
 *  a thread), `keyed` the command they opened it on (the key already counted as its use). */
interface Opened {
  entry?: Id;
  /** null: overall (P at the top of Today). */
  thread?: Id | null;
  keyed?: string;
}

type Run = (arg: string, name: string, opened: Opened) => void | Promise<void>;

interface Command {
  /** The feature it is (features.ts), counted when it runs. */
  f: Feature;
  names: string[];
  run: Run;
}

/** A command that needs a thread's name after it. */
const named =
  (run: (arg: string) => Promise<void>): Run =>
  (arg, name) => {
    if (!arg) flash(`usage: :${name} <thread>`, "warn");
    else return run(arg);
  };

/** A command about the thread on screen. */
const onCurrent =
  (run: (thread: Entry, arg: string) => Promise<void>): Run =>
  (arg) => {
    const c = view.current;
    if (!c) flash("No current thread", "warn");
    else return run(c, arg);
  };

/** The thread a typed name means: the live one called that, else a finished one. Several live
 *  ones share it: none is taken, the finder opens on the name to choose (names.ts). */
function threadCalled(arg: string, sw: Switch): Entry | "several" | undefined {
  const r = byName(store.model, arg, view.threads);
  if ("one" in r) return r.one;
  if ("none" in r) return exactMatch(arg, view.threads, titleOf);
  openSwitcher({ ...sw, query: arg });
  flash(`${String(r.several.length)} threads are called “${arg}”: pick one`);
  return "several";
}

async function goOrCreate(arg: string): Promise<void> {
  const hit = threadCalled(arg, { purpose: "go" });
  if (hit === "several") return;
  if (hit) switchTo(hit.id);
  else await createAndGo(arg);
}

async function subThread(arg: string): Promise<void> {
  const parent = view.current;
  if (!parent) flash("Open a thread first", "warn");
  else await createAndGo(arg, parent.id);
}

/** :in <thread> toggles like F, for what F acts on; plain :in opens F's finder. */
async function putIn(arg: string): Promise<void> {
  const threads = threadsForIn();
  if (!arg || !threads.length) {
    openIn();
    return;
  }
  const hit = threadCalled(arg, { purpose: "in", threads });
  if (hit === "several") return;
  if (hit) await toggleInAll(threads, hit.id);
  else flash(`No thread “${arg}”`, "warn");
}

async function deleteThread(thread: Entry): Promise<void> {
  const t = titleOf(thread);
  // Out of it first, to Today: a visit to a thread that's gone ends with it.
  if (view.current?.id === thread.id) leave();
  await act.deleteEntry(thread.id, `delete thread “${t}”`);
  flash(`Deleted thread “${t}”`, { toast: true, undo: true });
}

async function rename(thread: Entry, arg: string): Promise<void> {
  if (store.model.buffers.has(thread.id)) flash("Its name is its date's", "warn");
  else if (arg) await act.rename(renaming(thread, arg));
}

/** :private: the thread on screen private, or (if it is) not any more. */
async function togglePrivate(thread: Entry): Promise<void> {
  const on = !store.model.privacy.has(thread.id);
  await act.setPrivate(thread.id, on);
  flash(
    on
      ? "Private: out of sight from everywhere else, and out of screenshots while you're in it ([[u]] to undo)"
      : "Not private any more",
  );
}

/** A resolve-style change to the thread on screen, then a word about it. */
const mark = (change: (id: string) => Promise<unknown>, done: string) =>
  onCurrent(async (thread) => {
    await change(thread.id);
    flash(done);
  });

function side(arg: string): Promise<void> | undefined {
  if (arg === "left" || arg === "right") return setLayout({ side: arg });
  flash("usage: :side left|right", "warn");
  return undefined;
}

function width(arg: string): Promise<void> | undefined {
  const w = Number(arg);
  if (Number.isFinite(w) && w >= 240) return setLayout({ width: w });
  flash("usage: :width <px ≥ 240>", "warn");
  return undefined;
}

const COMMANDS: Command[] = [
  { f: "thread.go", names: ["e", "edit", "t", "thread"], run: named(goOrCreate) },
  { f: "thread.new", names: ["new"], run: named((arg) => createAndGo(arg)) },
  // The usage check comes first: :sub with no name says so even at Today.
  { f: "thread.new-inside", names: ["sub", "child"], run: named(subThread) },
  { f: "thread.in", names: ["in"], run: putIn },
  { f: "nav.today", names: ["leave", "close", "top", "root"], run: () => leave() },
  // What's in no thread is in the threads view now, with Recent and By area.
  { f: "threads.view", names: ["threads", "unfiled"], run: () => void (view.over = "threads") },
  { f: "thread.delete", names: ["delete"], run: onCurrent(deleteThread) },
  { f: "thread.rename", names: ["rename"], run: onCurrent(rename) },
  {
    f: "thread.names",
    names: ["names"],
    run: () => {
      ui.overlay = { kind: "names" };
    },
  },
  { f: "thread.private", names: ["private"], run: onCurrent(togglePrivate) },
  { f: "thread.open", names: ["open"], run: () => openCommand() },
  { f: "pane.popout", names: ["window"], run: () => popOut() },
  { f: "agents.view", names: ["agents", "context"], run: () => openContext() },
  { f: "agents.outliner", names: ["outliner"], run: () => openOutliner() },
  { f: "agents.canvas", names: ["canvas"], run: () => openCanvas() },
  { f: "agents.link", names: ["agent"], run: () => openAgentForSelected() },
  { f: "agents.issues", names: ["issues"], run: () => openIssues() },
  { f: "agents.verify", names: ["verify"], run: () => openVerify() },
  {
    f: "thread.notes",
    names: ["notes"],
    run: onCurrent((t) => {
      window.sidebar.openWriting(t.id);
      return Promise.resolve();
    }),
  },
  { f: "thread.finish", names: ["finish"], run: mark((id) => act.resolve(id, "done"), "Finished") },
  { f: "thread.let-go", names: ["letgo", "drop"], run: mark((id) => act.resolve(id, "let_go"), "Let go") },
  { f: "window.hide", names: ["hide"], run: () => setLayout({ hidden: true }) },
  // The window: docked to the screen's side (keeping other windows out of its strip), or floating.
  { f: "window.dock", names: ["dock", "float"], run: (_arg, name) => setLayout({ pinned: name === "dock" }) },
  // Which of neutron's hubs: the sandbox, or the real log (each with its own copy here).
  { f: "window.side", names: ["side"], run: side },
  { f: "window.width", names: ["width"], run: width },
  { f: "capture", names: ["capture"], run: () => capture() },
  { f: "edit.plain", names: ["plain"], run: togglePlain },
  { f: "plan.defer", names: ["defer"], run: (arg, _name, { entry }) => deferCommand(arg, entry) },
  { f: "plan.today", names: ["today"], run: (arg) => todayCommand(arg) },
  { f: "thread.bytime", names: ["bytime"], run: () => byTimeCommand() },
  { f: "challenge.predict", names: ["predict"], run: (arg, _name, { entry }) => predictCommand(arg, entry) },
  { f: "plan.due", names: ["due"], run: (arg, _name, { entry }) => dueCommand(arg, entry) },
  { f: "plan.lead", names: ["lead"], run: (arg, _name, { entry }) => leadCommand(arg, entry) },
  { f: "pin.pin", names: ["pin"], run: (arg, _name, opened) => pinCommand(arg, opened) },
  { f: "pin.unpin", names: ["unpin"], run: (_arg, _name, opened) => unpinCommand(opened) },
  {
    f: "help",
    names: ["help", "h"],
    run: () => {
      ui.overlay = { kind: "help" };
    },
  },
  { f: "yield", names: ["q", "quit"], run: () => window.sidebar.yieldFocus() },
];

export async function runCommand(line: string, opened: Opened = {}): Promise<void> {
  const [name = "", ...rest] = line.trim().replace(/^:/, "").split(/\s+/);
  if (!name) return;
  const command = COMMANDS.find((c) => c.names.includes(name));
  if (!command) {
    used("command.unknown", commandWord(name));
    flash(`Not a command: ${name}`, "warn");
    return;
  }
  if (opened.keyed !== name) used(command.f, `:${name}`);
  await command.run(rest.join(" ").trim(), name, opened);
}
