import type { OlderSettled, OlderSettledPages, OlderSettledScope } from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, ProjectId, type OrchestrationV2ThreadFamily } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vitest";

import { createOlderSettledLoader } from "./olderSettledLoader";

const ENV = EnvironmentId.make("env-1");
const PROJ = ProjectId.make("proj-1");

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

describe("createOlderSettledLoader", () => {
  it("does not mount any pages when olderSettled is null or has zero omitted counts", async () => {
    const registry = AtomRegistry.make();
    const olderAtom = Atom.make<OlderSettled | null>(null);
    const mountedKeys: string[] = [];

    const loader = createOlderSettledLoader({
      registry,
      olderSettled: {
        olderSettledAtom: () => olderAtom,
        pagesAtom: () => Atom.make<OlderSettledPages>({ reads: [], frontier: null, status: "ready" }),
        pageRowsAtom: () => Atom.make<ReadonlyArray<OrchestrationV2ThreadFamily>>([]),
        rowsKey: (_scope, pages) => `p:${String(pages)}`,
      },
      threadFamilies: {
        mountRows: (_reg, _env, key) => {
          mountedKeys.push(key);
          return () => undefined;
        },
      },
    });

    loader.ensureMounted(ENV);
    await flushMicrotasks();
    expect(mountedKeys).toEqual([]);

    registry.set(olderAtom, { before: "2026-12-01T00:00:00.000Z", beforeMs: 1, counts: new Map([[PROJ, 0]]) });
    await flushMicrotasks();
    expect(mountedKeys).toEqual([]);
    loader.dispose(ENV);
  });

  it("pages through older settled rows without flicker until frontier is null and releases on clear", async () => {
    const registry = AtomRegistry.make();
    const olderAtom = Atom.make<OlderSettled | null>({
      before: "2026-12-01T00:00:00.000Z",
      beforeMs: 1,
      counts: new Map([[PROJ, 40]]),
    });
    const pagesAtoms = new Map<number, Atom.Writable<OlderSettledPages>>([
      [
        1,
        Atom.make<OlderSettledPages>({
          reads: [],
          frontier: { settledAt: "2026-11-15T00:00:00.000Z" },
          status: "ready",
        }),
      ],
      [2, Atom.make<OlderSettledPages>({ reads: [], frontier: null, status: "ready" })],
    ]);
    const events: string[] = [];

    const loader = createOlderSettledLoader({
      registry,
      olderSettled: {
        olderSettledAtom: () => olderAtom,
        pagesAtom: (_scope: OlderSettledScope, pages: number) =>
          pagesAtoms.get(pages) ?? Atom.make<OlderSettledPages>({ reads: [], frontier: null, status: "ready" }),
        pageRowsAtom: () => Atom.make<ReadonlyArray<OrchestrationV2ThreadFamily>>([]),
        rowsKey: (_scope, pages) => `page:${String(pages)}`,
      },
      threadFamilies: {
        mountRows: (_reg, _env, key) => {
          events.push(`mount:${key}`);
          return () => events.push(`release:${key}`);
        },
      },
    });

    loader.ensureMounted(ENV);
    await flushMicrotasks();
    // Mounts page 2 before releasing page 1 so previously loaded rows never flicker out.
    expect(events).toEqual(["mount:page:1", "mount:page:2", "release:page:1"]);

    // Clearing olderSettled releases mounted rows cleanly.
    registry.set(olderAtom, null);
    await flushMicrotasks();
    expect(events).toEqual(["mount:page:1", "mount:page:2", "release:page:1", "release:page:2"]);
    loader.dispose(ENV);
  });

  it("stops paging at maxPages and does not retry infinitely on failed reads", async () => {
    const registry = AtomRegistry.make();
    const olderAtom = Atom.make<OlderSettled | null>({
      before: "2026-12-01T00:00:00.000Z",
      beforeMs: 1,
      counts: new Map([[PROJ, 999]]),
    });
    const mounted: number[] = [];

    const loader = createOlderSettledLoader({
      registry,
      maxPages: 3,
      olderSettled: {
        olderSettledAtom: () => olderAtom,
        pagesAtom: (_scope, pages) =>
          Atom.make<OlderSettledPages>({
            reads: [],
            frontier: { settledAt: `2026-11-0${String(pages)}T00:00:00.000Z` },
            status: pages === 2 ? "failed" : "ready",
          }),
        pageRowsAtom: () => Atom.make<ReadonlyArray<OrchestrationV2ThreadFamily>>([]),
        rowsKey: (_scope, pages) => `p:${String(pages)}`,
      },
      threadFamilies: {
        mountRows: (_reg, _env, key) => {
          mounted.push(Number(key.slice(2)));
          return () => undefined;
        },
      },
    });

    loader.ensureMounted(ENV);
    await flushMicrotasks();
    expect(mounted).toEqual([1, 2]);
    loader.dispose(ENV);
  });
});
