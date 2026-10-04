// The command line (:). Each command is a row: the names it answers to, and what it does with
// the rest of the line.
import { titleOf, withTitle, type Entry, type Id } from "$shared/model";
import { exactMatch } from "$shared/fuzzy";
import * as act from "./actions";
import { capture } from "./changes";
import { openSwitcher } from "./pickers";
import { pinCommand, unpinCommand } from "./pinkeys";
import { commitCommand, deferCommand, doneCommand } from "./plankeys";
import { flash, setLayout, ui } from "./ui.svelte";
import { createAndGo, leave, switchTo, toggleIn, view } from "./view.svelte";

/** What the line was opened for: c, >, X and P open it on a line about an entry (P: as filed in
 *  a thread). */
interface Opened {
  entry?: Id;
  thread?: Id;
}

type Run = (arg: string, name: string, opened: Opened) => void | Promise<void>;

interface Command {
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

async function goOrCreate(arg: string): Promise<void> {
  const hit = exactMatch(arg, view.threads, titleOf);
  if (hit) switchTo(hit.id);
  else await createAndGo(arg);
}

async function subThread(arg: string): Promise<void> {
  const parent = view.current;
  if (!parent) flash("Open a thread first", "warn");
  else await createAndGo(arg, parent.id);
}

/** :in <thread> toggles like F; plain :in opens F's finder. */
async function putIn(arg: string): Promise<void> {
  if (!view.current) {
    flash("Open a thread first", "warn");
    return;
  }
  if (!arg) {
    openSwitcher({ purpose: "in" });
    return;
  }
  const hit = exactMatch(arg, view.threads, titleOf);
  if (hit) await toggleIn(hit.id);
  else flash(`No thread “${arg}”`, "warn");
}

async function deleteThread(thread: Entry): Promise<void> {
  const t = titleOf(thread);
  await act.deleteEntry(thread.id, `delete thread “${t}”`);
  flash(`Deleted thread “${t}”, u to undo`);
}

async function rename(thread: Entry, arg: string): Promise<void> {
  if (arg) await act.editText(thread.id, withTitle(thread, arg));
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
  { names: ["e", "edit", "t", "thread"], run: named(goOrCreate) },
  { names: ["new"], run: named((arg) => createAndGo(arg)) },
  // The usage check comes first: :sub with no name says so even at Today.
  { names: ["sub", "child"], run: named(subThread) },
  { names: ["in"], run: putIn },
  { names: ["leave", "close", "top", "root", "unfiled"], run: () => leave() },
  { names: ["delete"], run: onCurrent(deleteThread) },
  { names: ["rename"], run: onCurrent(rename) },
  { names: ["open"], run: mark(act.openPursuit, "Opened as a pursuit") },
  { names: ["finish"], run: mark((id) => act.resolve(id, "done"), "Finished") },
  { names: ["letgo", "drop"], run: mark((id) => act.resolve(id, "let_go"), "Let go") },
  { names: ["hide"], run: () => setLayout({ hidden: true }) },
  // The window: docked to the screen's side (keeping other windows out of its strip), or floating.
  { names: ["dock", "float"], run: (_arg, name) => setLayout({ pinned: name === "dock" }) },
  { names: ["side"], run: side },
  { names: ["width"], run: width },
  { names: ["capture"], run: () => capture() },
  { names: ["commit"], run: (arg, _name, { entry }) => commitCommand(arg, entry) },
  { names: ["defer"], run: (arg, _name, { entry }) => deferCommand(arg, entry) },
  { names: ["done"], run: (arg, _name, { entry }) => doneCommand(arg, entry) },
  { names: ["pin"], run: (arg, _name, opened) => pinCommand(arg, opened) },
  { names: ["unpin"], run: (_arg, _name, opened) => unpinCommand(opened) },
  {
    names: ["help", "h"],
    run: () => {
      ui.overlay = { kind: "help" };
    },
  },
  { names: ["q", "quit"], run: () => window.sidebar.yieldFocus() },
];

export async function runCommand(line: string, opened: Opened = {}): Promise<void> {
  const [name = "", ...rest] = line.trim().replace(/^:/, "").split(/\s+/);
  if (!name) return;
  const command = COMMANDS.find((c) => c.names.includes(name));
  if (command) await command.run(rest.join(" ").trim(), name, opened);
  else flash(`Not a command: ${name}`, "warn");
}
