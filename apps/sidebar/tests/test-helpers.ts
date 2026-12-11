import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { newId } from "$shared/ids";
import { localModel, type Draft, type Ev, type Id, type Model } from "$shared/model";

interface StampOptions {
  readonly at?: string;
  readonly actor?: Ev["actor"];
  readonly device?: string;
}

export interface TestClock {
  readonly ms: number;
  readonly set: (ms: number) => number;
  readonly stamp: (draft: Draft, opts?: StampOptions) => Ev;
  readonly apply: (m: Model, ...drafts: Draft[]) => Model;
  readonly applyIds: (m: Model, ...drafts: Draft[]) => Id[];
  readonly makeModel: (...drafts: Draft[]) => Model;
}

/** Monotonic clock + event stamper for sidebar model tests. */
export function createClock(
  startIso: string | number = "2026-11-08T15:00:00.000Z",
  stepMs = 1000,
  defaultDevice = "test",
): TestClock {
  let current = typeof startIso === "number" ? startIso : Date.parse(startIso);
  const stampEv = (draft: Draft, opts?: StampOptions): Ev => {
    current += stepMs;
    return {
      id: newId(current),
      at: opts?.at ?? new Date(current).toISOString(),
      actor: opts?.actor ?? "you",
      device: opts?.device ?? defaultDevice,
      ...draft,
    };
  };
  const applyTo = (m: Model, ...drafts: Draft[]): Model => {
    for (const d of drafts) m.apply(stampEv(d));
    return m;
  };
  const applyIdsTo = (m: Model, ...drafts: Draft[]): Id[] =>
    drafts.map((d) => {
      const ev = stampEv(d);
      m.apply(ev);
      return ev.id;
    });
  return {
    get ms() {
      return current;
    },
    set(ms: number) {
      current = ms;
      return current;
    },
    stamp: stampEv,
    apply: applyTo,
    applyIds: applyIdsTo,
    makeModel: (...drafts: Draft[]) => applyTo(localModel(), ...drafts),
  };
}

const sharedClock = createClock();

export const apply = (m: Model, ...drafts: Draft[]): Model => sharedClock.apply(m, ...drafts);
export const makeModel = (...drafts: Draft[]): Model => sharedClock.makeModel(...drafts);

export const createDraft = (entry: Id, text = entry): Draft => ({ type: "create", data: { entry, text } });
export const fileDraft = (entry: Id, thread: Id): Draft => ({ type: "file", data: { entry, thread } });
export const ids = (list: readonly { readonly id: Id }[]): Id[] => list.map((x) => x.id);

export function entryIdsIn(facts: readonly Ev[]): Id[] {
  return [...new Set(facts.flatMap((f) => ("entry" in f.data ? [f.data.entry] : [])))];
}

/** Replay `facts` into a fresh model and project a result. */
export function outOf<T>(facts: readonly Ev[], project: (m: Model) => T): T {
  const m = localModel();
  for (const f of facts) m.apply(f);
  return project(m);
}

/** Deterministic case-fixture fact builder matching checked-in `*.cases.json` files. */
export function makeFactBuilder(
  prefix: string,
  baseIso = "2026-11-17T12:00:00.000Z",
  device = "cases",
): (type: string, data: Record<string, unknown>) => Ev {
  let n = 0;
  const base = baseIso.slice(0, 17);
  return (type, data) =>
    ({
      id: `${prefix}${String(++n).padStart(4, "0")}`,
      type,
      at: `${base}${String(n % 60).padStart(2, "0")}.000Z`,
      actor: "you",
      device,
      data,
    }) as Ev;
}

/** Verify (and optionally update with UPDATE_CASES=1) a checked-in `*.cases.json` suite. */
export function verifyCases<C extends { readonly name: string; readonly facts: Ev[] }>(
  file: URL,
  cases: readonly C[],
  compute: (name: string, facts: Ev[]) => C,
): void {
  if (process.env.UPDATE_CASES) writeFileSync(file, `${JSON.stringify(cases, null, 2)}\n`);
  const recorded = JSON.parse(readFileSync(file, "utf8")) as C[];
  it.each(recorded.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(compute(c.name, c.facts)).toEqual(c);
  });
  it("the cases recorded are these", () => {
    expect(recorded.map((c) => c.name)).toEqual(cases.map((c) => c.name));
  });
}

/** Stamp a batch of drafts with deterministic device-prefixed IDs (for fast-check property tests). */
export function stampBatch(
  drafts: readonly Draft[],
  opts: {
    readonly device?: string;
    readonly baseMs?: number;
    readonly offsets?: readonly number[];
    readonly cumulative?: boolean;
    readonly unitMs?: number;
    readonly idPrefix?: string;
    readonly idPad?: number;
    readonly idOffset?: number;
  } = {},
): Ev[] {
  const device = opts.device ?? "laptop";
  const baseMs = opts.baseMs ?? Date.parse("2026-10-03T09:00:00Z");
  const unitMs = opts.unitMs ?? 1000;
  const idPrefix = opts.idPrefix ?? device;
  const idPad = opts.idPad ?? 4;
  const idOffset = opts.idOffset ?? 0;
  let acc = baseMs;
  return drafts.map((d, i) => {
    const step = opts.offsets ? (opts.offsets[i] ?? 0) : idOffset + i;
    const ms = opts.cumulative ? (acc += step * unitMs) : baseMs + step * unitMs;
    return {
      id: `${idPrefix}${String(idOffset + i).padStart(idPad, "0")}`,
      at: new Date(ms).toISOString(),
      actor: "you",
      device,
      ...d,
    };
  });
}
