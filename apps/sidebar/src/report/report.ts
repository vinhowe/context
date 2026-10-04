// The usage report (`pnpm usage`, cli.ts): which sidebar features get used, from a device's usage
// counts (read over ssh, read only) and the hub's event log here. Says plainly what it couldn't
// read rather than failing.
//
//   pnpm usage                  photon's counts, and the hub's event log
//   pnpm usage --from <folder>  counts from a folder here instead (a copy, or test data)
//   pnpm usage --host <name>    another device's counts
//   pnpm usage --events <file>  another event log
//   pnpm usage --all            keep what an agent did over CDP (left out otherwise)
import { homedir } from "node:os";
import { join } from "node:path";
import type { Ev } from "../shared/model";
import { dayOf } from "../shared/plan";
import { chancesByDay, type Situation } from "./chances";
import { outcomesOf } from "./outcomes";
import { printEvents, printUsage } from "./print";
import { fetchFrom, parseUsage, readEvents, readFolder, type Fetched } from "./source";
import { summarize } from "./summary";

const HUB_EVENTS = join(homedir(), ".local/share/note-hub/events.jsonl");

function option(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** `where`: the device, or the folder the counts were read from. */
function usagePart(got: Fetched, where: string, chances: Map<string, Set<Situation>>, all: boolean): string[] {
  if ("failed" in got) return [`Couldn't read the usage counts on ${where} (${got.failed}).`];
  if ("missing" in got)
    return [
      `No usage counted on ${where} yet: ${got.missing} isn't there.`,
      "Counting starts the first time a build that counts runs there.",
    ];
  const u = parseUsage(got.text);
  if (!u.lines.length && !u.starts.length) return [`No usage counted on ${where} yet: its files are empty.`];
  return printUsage(summarize(u, chances, all), where);
}

function eventsPart(evs: Ev[] | { missing: string }, chances: Map<string, Set<Situation>>): string[] {
  if (!Array.isArray(evs)) return [`No event log at ${evs.missing}.`];
  return printEvents({ events: evs.length, outcomes: outcomesOf(evs), chances });
}

export function report(argv: string[]): string[] {
  const host = option(argv, "--host") ?? "photon";
  const from = option(argv, "--from");
  const evs = readEvents(option(argv, "--events") ?? HUB_EVENTS);
  const chances = Array.isArray(evs) ? chancesByDay(evs, dayOf(Date.now())) : new Map<string, Set<Situation>>();
  const got = from ? readFolder(from) : fetchFrom(host);
  const where = from ? "this machine" : host;
  return [...usagePart(got, where, chances, argv.includes("--all")), "", ...eventsPart(evs, chances)];
}
