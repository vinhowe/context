import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocumentStore, stripDocumentActivity } from "./documents.js";
import type { DocumentBinding } from "./documents.js";
import type { DocumentRequest } from "@note-agent/shared";
import { findRegion, changedOutsideRegion } from "./threads.js";

type Commit = Extract<DocumentRequest, { type: "document.commit" }>;
const binding: DocumentBinding = {
  id: "example",
  storage: { note: "example.md", format: "json-fence" },
  schema: "example/v1",
  jsonSchema: {
    type: "object",
    required: ["items"],
    additionalProperties: false,
    properties: { items: { type: "array", items: { type: "string" } } },
  },
  initialData: { items: [] },
  activity: { destination: "daily" },
};
let vault: string;
const makeStore = (bindings = [binding]) =>
  new DocumentStore({
    vaultDir: vault,
    timeZone: "America/Denver",
    bindings,
    now: () => new Date("2026-09-30T01:02:00Z"),
  });
const request = (baseRevision: string | null, operationId = "op1"): Commit => ({
  type: "document.commit",
  id: "request1",
  document: "example",
  operationId,
  baseRevision,
  changes: [{ op: "add", path: "/items/-", value: "walk" }],
});
const day = "2026-09-29.md";
beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), "documents-test-"));
  await mkdir(join(vault, "_templates"));
  await writeFile(join(vault, "_templates/daily.md"), "# {{date}}\n\nMy prose.\n");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(vault, { recursive: true, force: true });
});

describe("note-backed documents", () => {
  it("reads missing documents without creating notes and commits data validated against schema", async () => {
    const store = makeStore();
    expect(await store.get("example")).toMatchObject({ exists: false, revision: null, data: { items: [] } });
    await expect(readFile(join(vault, "example.md"))).rejects.toMatchObject({ code: "ENOENT" });
    const saved = await store.commit(request(null));
    expect(saved.state).toMatchObject({ exists: true, data: { items: ["walk"] } });
    expect(saved.state.revision).toMatch(/^[a-f0-9]{64}$/);
    expect((await makeStore().get("example")).data).toEqual(saved.state.data);
  });
  it("preserves surrounding prose and ignores JSON examples inside other fences", async () => {
    const store = makeStore();
    await store.commit(request(null));
    const original = await readFile(join(vault, "example.md"), "utf8");
    const before = "# My document\r\n\r\n````markdown\n```json\n{}\n```\n````\n";
    const after = "\nOther notes with unusual spacing.  \r\n";
    await writeFile(join(vault, "example.md"), before + original + after);
    await store.commit(request((await store.get("example")).revision, "op2"));
    const text = await readFile(join(vault, "example.md"), "utf8");
    expect(text.startsWith(before)).toBe(true);
    expect(text.endsWith(after)).toBe(true);
  });
  it("rejects stale revisions and serializes simultaneous commits", async () => {
    const store = makeStore();
    const results = await Promise.allSettled([store.commit(request(null, "a")), store.commit(request(null, "b"))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(rejected?.reason).toMatchObject({ code: "conflict", state: { data: { items: ["walk"] } } });
  });
  it("deduplicates after restart, tolerates reordered object keys, and refuses changed payloads", async () => {
    const commit = request(null);
    await makeStore().commit(commit);
    const restart = makeStore();
    const retry = {
      ...commit,
      id: "new-correlation",
      changes: [{ value: "walk", path: "/items/-", op: "add" as const }],
    };
    expect(await restart.commit(retry)).toMatchObject({ replayed: true, state: { data: { items: ["walk"] } } });
    await expect(restart.commit({ ...commit, changes: [] })).rejects.toMatchObject({ code: "operation_reused" });
  });
  it("validates the entire patch atomically, including test operations and schema", async () => {
    const store = makeStore();
    const saved = await store.commit(request(null));
    const base = request(saved.state.revision, "fail");
    await expect(
      store.commit({ ...base, changes: [...base.changes, { op: "test", path: "/items/0", value: "wrong" }] }),
    ).rejects.toMatchObject({ code: "invalid_patch" });
    await expect(
      store.commit({ ...base, changes: [{ op: "replace", path: "/items", value: 4 }] }),
    ).rejects.toMatchObject({ code: "invalid_data" });
    expect(await store.get("example")).toEqual(saved.state);
  });
  it("supports RFC6902 move, copy, replace, remove and escaped JSON pointers", async () => {
    const b = { ...binding, jsonSchema: { type: "object" }, initialData: { "a/b": { "~key": [1, 2] } } };
    const store = makeStore([b]);
    const result = await store.commit({
      ...request(null),
      changes: [
        { op: "copy", from: "/a~1b/~0key", path: "/copy" },
        { op: "move", from: "/copy/0", path: "/copy/1" },
        { op: "replace", path: "/copy/0", value: 7 },
        { op: "remove", path: "/a~1b" },
        { op: "test", path: "/copy", value: [7, 1] },
      ],
    });
    expect(result.state.data).toEqual({ copy: [7, 1] });
  });
  it("refuses prototype modifications", async () => {
    const store = makeStore([{ ...binding, jsonSchema: { type: "object" } }]);
    await expect(
      store.commit({ ...request(null), changes: [{ op: "add", path: "/__proto__/polluted", value: true }] }),
    ).rejects.toMatchObject({ code: "invalid_patch" });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it.each([
    "# human text without a JSON block\n",
    "```json\n{broken\n```\n",
    "```json\n{}\n```\n```json\n{}\n```\n",
    "```json\n{}\n",
  ])("leaves malformed or ambiguous notes untouched: %s", async (text) => {
    await writeFile(join(vault, "example.md"), text);
    await expect(makeStore().get("example")).rejects.toMatchObject({ code: "invalid_document" });
    await expect(makeStore().commit(request(null))).rejects.toMatchObject({ code: "invalid_document" });
    expect(await readFile(join(vault, "example.md"), "utf8")).toBe(text);
  });
  it("detects hand edits through whole-note revisions and validates edited data", async () => {
    const store = makeStore();
    const saved = await store.commit(request(null));
    const path = join(vault, "example.md");
    const original = await readFile(path, "utf8");
    await writeFile(path, "human introduction\n" + original);
    await expect(store.commit(request(saved.state.revision, "new"))).rejects.toMatchObject({ code: "conflict" });
    await writeFile(path, original.replace('"items": [', '"unexpected": ['));
    await expect(store.get("example")).rejects.toMatchObject({ code: "invalid_document" });
  });
  it("allows only registered contained paths and rejects symlink targets", async () => {
    await expect(makeStore().get("../../secret")).rejects.toMatchObject({ code: "unknown_document" });
    expect(() => makeStore([{ ...binding, storage: { format: "json-fence", note: "../escape.md" } }])).toThrow();
    await symlink(join(vault, "_templates/daily.md"), join(vault, "example.md"));
    await expect(makeStore().get("example")).rejects.toMatchObject({ code: "invalid_path" });
  });
});

describe("recoverable daily activity", () => {
  it("mirrors once in the vault timezone and preserves the terminal threads region", async () => {
    const prose = "# Today\n\nHandwritten note.\n\n";
    const threads = "------\n# threads\n## current\n- 10:00 cue\n------\n";
    await writeFile(join(vault, day), prose + threads);
    const commit = {
      ...request(null),
      activity: { text: "Added an observation\nSecond line", references: ["example#Observation"] },
    };
    expect(await makeStore().commit(commit)).toMatchObject({ activityPending: false });
    await makeStore().recoverActivity();
    await makeStore().commit(commit);
    const text = await readFile(join(vault, day), "utf8");
    expect(text.match(/document-event:/g)).toHaveLength(1);
    expect(text).toContain("- 19:02 · Added an observation\n  Second line\n  [[example#Observation]]");
    expect(findRegion(text)?.body).toContain("## current");
    expect(stripDocumentActivity(text)).toBe(prose + threads);
    expect(changedOutsideRegion(prose + threads, stripDocumentActivity(text))).toBe(false);
  });
  it("keeps canonical success and recovers failed activity after restart", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await mkdir(join(vault, day)); // force a mirror write failure
    const commit = { ...request(null), activity: { text: "Captured" } };
    const saved = await makeStore().commit(commit);
    expect(saved).toMatchObject({ activityPending: true, state: { data: { items: ["walk"] } } });
    await rm(join(vault, day), { recursive: true });
    await makeStore().recoverActivity();
    expect(await readFile(join(vault, day), "utf8")).toContain("Captured");
    expect(await makeStore().commit(commit)).toMatchObject({ replayed: true, activityPending: false });
    expect(quiet).toHaveBeenCalled();
  });
  it("serializes activity from different documents into the same day", async () => {
    const store = makeStore([
      binding,
      { ...binding, id: "second", storage: { note: "second.md", format: "json-fence" } },
    ]);
    await Promise.all([
      store.commit({ ...request(null), activity: { text: "one" } }),
      store.commit({ ...request(null), document: "second", activity: { text: "two" } }),
    ]);
    const text = await readFile(join(vault, day), "utf8");
    expect(text).toContain("· one");
    expect(text).toContain("· two");
    expect(text.match(/document-event:/g)).toHaveLength(2);
  });
  it("requires an activity grant and leaves malformed daily regions untouched", async () => {
    await expect(
      makeStore([{ ...binding, activity: undefined }]).commit({ ...request(null), activity: { text: "no" } }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const text = "human\n<!-- document-activity:start -->\nbroken\n";
    await writeFile(join(vault, day), text);
    expect(await makeStore().commit({ ...request(null), activity: { text: "pending" } })).toMatchObject({
      activityPending: true,
    });
    expect(await readFile(join(vault, day), "utf8")).toBe(text);
  });
});
