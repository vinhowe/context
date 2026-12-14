import { writeFileSync } from "node:fs";
import type { Snapshot, Trace } from "./drive.ts";

const FIELDS = ["scroll", "text", "focus", "input", "selected", "calls", "dom", "shot"] as const;

/** Where two values first differ, with a little context. */
function where(a: string, b: string): string {
  let p = 0;
  while (p < a.length && a[p] === b[p]) p++;
  const from = Math.max(0, p - 60);
  return `  was: …${a.slice(from, p + 160)}\n  now: …${b.slice(from, p + 160)}`;
}

interface Difference {
  field: (typeof FIELDS)[number] | "step";
  message: string;
}

export function compare(was: Snapshot[], now: Snapshot[]): Difference[] {
  const changes: Difference[] = [];
  const hashes: Difference[] = [];
  for (const [i, a] of was.entries()) {
    const b = now[i];
    if (!b) {
      changes.push({ field: "step", message: `#${String(i)} ${a.label}: missing (the script is shorter now)` });
      break;
    }
    for (const field of FIELDS) {
      if (a[field] === undefined) continue;
      const va = JSON.stringify(a[field]);
      const vb = b[field] === undefined ? "(none)" : JSON.stringify(b[field]);
      if (va === vb) continue;
      const message = `#${String(i)} ${a.label} [${field}]`;
      if (field === "dom" || field === "shot") hashes.push({ field, message });
      else changes.push({ field, message: `${message}\n${where(va, vb)}` });
    }
  }
  for (const [i, s] of now.slice(was.length).entries()) {
    changes.push({ field: "step", message: `#${String(was.length + i)} ${s.label}: new (not recorded yet)` });
  }
  return [...changes, ...hashes];
}

export const realErrors = (t: Trace) => t.errors.filter((e) => !e.includes("ERR_UNKNOWN_URL_SCHEME")); // asset:// images

export function report(diffs: Difference[], errors: string[], steps: number): number {
  for (const e of errors) console.log(`page error: ${e}`);
  if (diffs.length) {
    const counts = new Map<string, number>();
    for (const { field } of diffs) counts.set(field, (counts.get(field) ?? 0) + 1);
    console.log([...counts].map(([field, count]) => `${field}: ${String(count)}`).join(", "));
    for (const d of diffs) console.log(d.message);
  }
  console.log(`${String(steps)} steps, ${String(diffs.length)} differences, ${String(errors.length)} page errors`);
  return diffs.length || errors.length ? 1 : 0;
}

export function record(path: string, trace: Trace): number {
  const errors = realErrors(trace);
  if (errors.length) {
    console.error("Recording skipped because of page errors. golden.json is unchanged.");
  } else {
    writeFileSync(path, JSON.stringify(trace.steps, null, 1) + "\n");
    console.log(`recorded ${String(trace.steps.length)} steps in golden.json`);
  }
  return report([], errors, trace.steps.length);
}
