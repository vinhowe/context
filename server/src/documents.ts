/** Deterministic note-backed documents. Transport and app semantics stay outside this store. */
import { lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Ajv } from "ajv";
import type { ValidateFunction } from "ajv";
import jsonPatch from "fast-json-patch";
import type { DocumentActivity, DocumentRequest, DocumentState, JsonValue } from "@note-agent/shared";
import { ensureDailyNote } from "./daily-note.js";
import { capture, isRecord, missingAsNull, sole } from "./narrow.js";
import { recordSelfWrite } from "./self-writes.js";
import { findRegion } from "./threads.js";

export interface DocumentBinding {
  id: string;
  storage: { note: string; format: "json-fence" };
  schema: string;
  /** JSON Schema draft-07. Validation is required, including for direct note edits. */
  jsonSchema: Record<string, unknown>;
  initialData: JsonValue;
  activity?: { destination: "daily" };
}
type Commit = Extract<DocumentRequest, { type: "document.commit" }>;
interface Receipt {
  operationId: string;
  fingerprint: string;
  at: string;
  activity?: DocumentActivity & { day: string; time: string };
}
interface Envelope {
  formatVersion: 1;
  schema: string;
  data: JsonValue;
  receipts: Receipt[];
}
interface Loaded {
  state: DocumentState;
  text: string | null;
  envelope: Envelope;
}
export class DocumentError extends Error {
  constructor(
    public code: string,
    message: string,
    public state?: DocumentState,
  ) {
    super(message);
  }
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
function fail(code: string, message: string): never {
  throw new DocumentError(code, message);
}
// Canonical request hashing: JSON object key order must not change retry identity.
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v !== null && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}
const START = "<!-- document-activity:start -->";
const END = "<!-- document-activity:end -->";
const ACTIVITY_RE = /^<!-- document-activity:start -->\r?\n[\s\S]*?^<!-- document-activity:end -->(?:\r?\n)?/gm;
export function stripDocumentActivity(text: string): string {
  return text.replace(ACTIVITY_RE, "");
}

/** Identify only top-level fences, ignoring JSON-looking text inside other fenced blocks. */
function jsonRegion(text: string): { start: number; end: number; body: string } {
  let offset = 0;
  let fence: { char: string; count: number; start: number; bodyStart: number; json: boolean } | null = null;
  const found: { start: number; end: number; body: string }[] = [];
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const bare = line.replace(/\r?\n$/, "");
    if (!fence) {
      const m = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(bare);
      if (m)
        fence = {
          char: capture(m, 2).charAt(0),
          count: capture(m, 2).length,
          start: offset,
          bodyStart: offset + line.length,
          json: capture(m, 3).trim() === "json",
        };
    } else if (new RegExp(`^ {0,3}${fence.char}{${fence.count},}[ \\t]*$`).test(bare)) {
      if (fence.json)
        found.push({ start: fence.start, end: offset + bare.length, body: text.slice(fence.bodyStart, offset) });
      fence = null;
    }
    offset += line.length;
  }
  return (
    (fence?.json ? undefined : sole(found)) ??
    fail("invalid_document", "Expected exactly one complete top-level json fence; note left untouched.")
  );
}
function render(text: string | null, envelope: Envelope): string {
  const block = "```json\n" + JSON.stringify(envelope, null, 2) + "\n```";
  if (text === null) return block + "\n";
  const r = jsonRegion(text);
  return text.slice(0, r.start) + block + text.slice(r.end);
}
function checkActivity(activity: unknown): asserts activity is DocumentActivity {
  const a = isRecord(activity) ? activity : undefined;
  if (
    !a ||
    typeof a.text !== "string" ||
    !a.text.trim() ||
    a.text.length > 16_000 ||
    (a.references !== undefined &&
      (!Array.isArray(a.references) ||
        a.references.length > 30 ||
        a.references.some((r: unknown) => typeof r !== "string" || !r || r.length > 500 || /[[\]\r\n|]/.test(r))))
  ) {
    fail("invalid_request", "Invalid activity text or note references.");
  }
}
/** A note's json-fence envelope, checked down to its receipts; `load` checks the data itself
 *  against the binding's JSON Schema. */
function parseEnvelope(body: string, schema: string): Envelope {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    return fail("invalid_document", "Malformed JSON; note left untouched.");
  }
  if (!isRecord(v) || v.formatVersion !== 1 || v.schema !== schema || !Array.isArray(v.receipts)) {
    return fail("invalid_document", "Unsupported document envelope or schema; note left untouched.");
  }
  checkReceipts(v.receipts as unknown[]);
  return v as unknown as Envelope; // checked above, but for `data`
}
function checkReceipts(receipts: unknown[]): void {
  const ids = new Set<string>();
  for (const r of receipts) {
    if (
      !isRecord(r) ||
      typeof r.operationId !== "string" ||
      ids.has(r.operationId) ||
      typeof r.fingerprint !== "string" ||
      typeof r.at !== "string"
    )
      fail("invalid_document", "Invalid operation receipts.");
    ids.add(r.operationId);
    if (r.activity) checkStamped(r.activity);
  }
}
/** A receipt's activity: checked as on commit, plus the local day and time it was stamped with. */
function checkStamped(activity: unknown): void {
  checkActivity(activity);
  const { day, time } = activity as { day?: unknown; time?: unknown };
  if (
    typeof day !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    typeof time !== "string" ||
    !/^\d{2}:\d{2}$/.test(time)
  )
    fail("invalid_document", "Invalid activity timestamp.");
}
/** A binding's own shape (uniqueness is the store's check; ajv compiles the schema itself). */
function isBinding(b: unknown): b is DocumentBinding {
  return (
    isRecord(b) &&
    typeof b.id === "string" &&
    /^[a-zA-Z0-9_-]{1,80}$/.test(b.id) &&
    isStorage(b.storage) &&
    hasDefinition(b) &&
    (b.activity === undefined || (isRecord(b.activity) && b.activity.destination === "daily"))
  );
}
function isStorage(s: unknown): s is DocumentBinding["storage"] {
  return (
    isRecord(s) &&
    s.format === "json-fence" &&
    typeof s.note === "string" &&
    s.note.endsWith(".md") &&
    !s.note.includes("\\") &&
    !s.note.split("/").some((p) => !p || p.startsWith(".")) &&
    !/^\d{4}-\d{2}-\d{2}\.md$/.test(s.note)
  );
}
function hasDefinition(b: Record<string, unknown>): boolean {
  return (
    typeof b.schema === "string" &&
    !!b.schema &&
    !!b.jsonSchema &&
    Object.hasOwn(b, "initialData") &&
    b.initialData !== undefined
  );
}
export class DocumentStore {
  private bindings = new Map<string, DocumentBinding>();
  private validators = new Map<string, ValidateFunction>();
  // One queue also serializes daily mirrors shared by different documents.
  private tail: Promise<unknown> = Promise.resolve();
  /** `bindings` as read from the bindings file: each is checked here before it is used. */
  constructor(private options: { vaultDir: string; timeZone: string; bindings: unknown[]; now?: () => Date }) {
    const ajv = new Ajv({ strict: true, allErrors: true });
    const paths = new Set<string>();
    const schemas = new Map<string, { definition: string; validate: ValidateFunction }>();
    for (const b of options.bindings) {
      if (!isBinding(b) || this.bindings.has(b.id) || paths.has(b.storage.note))
        throw new Error("Invalid or duplicate document binding");
      const definition = canonical(b.jsonSchema);
      const previous = schemas.get(b.schema);
      if (previous && previous.definition !== definition)
        throw new Error(`Conflicting definitions for schema ${b.schema}`);
      const validate = previous?.validate ?? ajv.compile(b.jsonSchema);
      schemas.set(b.schema, { definition, validate });
      if (!validate(b.initialData))
        throw new Error(`Invalid initial data for ${b.id}: ${ajv.errorsText(validate.errors)}`);
      paths.add(b.storage.note);
      this.bindings.set(b.id, structuredClone(b));
      this.validators.set(b.id, validate);
    }
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work);
    this.tail = next.catch(() => undefined);
    return next;
  }
  private binding(id: string): DocumentBinding {
    return this.bindings.get(id) ?? fail("unknown_document", "Document is not registered.");
  }
  private valid(id: string, data: JsonValue): boolean {
    return (this.validators.get(id) ?? fail("unknown_document", "Document is not registered."))(data);
  }
  documentsForPath(path: string): string[] {
    return [...this.bindings.values()].filter((b) => b.storage.note === path).map((b) => b.id);
  }
  private async safePath(rel: string): Promise<string> {
    const root = resolve(this.options.vaultDir);
    let current = root;
    for (const part of rel.split("/")) {
      current = join(current, part);
      const info = await lstat(current).catch(missingAsNull);
      if (info?.isSymbolicLink()) fail("invalid_path", "Document paths may not traverse symbolic links.");
    }
    return current;
  }
  private async read(rel: string): Promise<string | null> {
    return readFile(await this.safePath(rel), "utf8").catch(missingAsNull);
  }
  private async load(id: string): Promise<Loaded> {
    const b = this.binding(id);
    const text = await this.read(b.storage.note);
    const envelope: Envelope =
      text === null
        ? { formatVersion: 1, schema: b.schema, data: structuredClone(b.initialData), receipts: [] }
        : parseEnvelope(jsonRegion(text).body, b.schema);
    if (!this.valid(id, envelope.data))
      fail("invalid_document", "Document data does not match its registered JSON Schema.");
    return {
      text,
      envelope,
      state: {
        document: id,
        schema: b.schema,
        data: envelope.data,
        exists: text !== null,
        revision: text === null ? null : hash(text),
      },
    };
  }
  get(id: string): Promise<DocumentState> {
    return this.serial(async () => (await this.load(id)).state);
  }

  /** Atomic replacement + fsync; recheck before rename. External editors do not honor our
   * queue, so this is NOT filesystem-wide CAS. See docs/documents.md for that boundary. */
  private async replace(rel: string, expected: string | null, text: string): Promise<void> {
    const path = await this.safePath(rel);
    await mkdir(dirname(path), { recursive: true });
    const tmp = join(dirname(path), `.document-${randomUUID()}.tmp`);
    try {
      const f = await open(tmp, "wx", 0o600);
      try {
        await f.writeFile(text, "utf8");
        await f.sync();
      } finally {
        await f.close();
      }
      if ((await this.read(rel)) !== expected) fail("conflict", "Note changed before the write could commit.");
      recordSelfWrite(rel, text);
      await rename(tmp, path);
      const dir = await open(dirname(path), "r");
      try {
        await dir.sync();
      } finally {
        await dir.close();
      }
    } finally {
      await unlink(tmp).catch(missingAsNull);
    }
  }
  commit(request: Commit): Promise<{ state: DocumentState; replayed: boolean; activityPending: boolean }> {
    return this.serial(async () => {
      const b = this.binding(request.document);
      if (
        typeof request.operationId !== "string" ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(request.operationId) ||
        !(
          request.baseRevision === null ||
          (typeof request.baseRevision === "string" && /^[a-f0-9]{64}$/.test(request.baseRevision))
        ) ||
        !Array.isArray(request.changes) ||
        request.changes.length > 1000 ||
        JSON.stringify(request).length > 2_000_000
      ) {
        fail("invalid_request", "Invalid commit envelope.");
      }
      if (request.activity !== undefined) {
        checkActivity(request.activity);
        if (!b.activity) fail("invalid_request", "Daily activity is not enabled for this document.");
      }
      const fingerprint = hash(
        canonical({ baseRevision: request.baseRevision, changes: request.changes, activity: request.activity ?? null }),
      );
      const current = await this.load(b.id);
      const receipt = current.envelope.receipts.find((r) => r.operationId === request.operationId);
      if (receipt) {
        if (receipt.fingerprint !== fingerprint)
          fail("operation_reused", "Operation ID was already used with different contents.");
        const activityPending = !(await this.mirror(b, current.envelope.receipts));
        return { state: current.state, replayed: true, activityPending };
      }
      if (request.baseRevision !== current.state.revision)
        throw new DocumentError(
          "conflict",
          "Document changed; reapply your intended action against current state.",
          current.state,
        );
      let data: JsonValue;
      try {
        const patched = jsonPatch.applyPatch<JsonValue | undefined>(
          structuredClone(current.envelope.data),
          request.changes,
          true,
          true,
          true,
        ).newDocument;
        // JSON Patch root removal produces undefined, which is not a JSON document.
        if (patched === undefined || !isDeepStrictEqual(JSON.parse(JSON.stringify(patched)), patched))
          throw new Error("Result is not JSON");
        data = patched;
      } catch {
        return fail("invalid_patch", "Invalid JSON Patch or failed test; nothing was written.");
      }
      if (!this.valid(b.id, data)) fail("invalid_data", "Result does not match the registered JSON Schema.");
      const now = this.options.now?.() ?? new Date();
      const nextReceipt: Receipt = { operationId: request.operationId, fingerprint, at: now.toISOString() };
      if (request.activity) {
        const day = new Intl.DateTimeFormat("en-CA", {
          timeZone: this.options.timeZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(now);
        const time = new Intl.DateTimeFormat("en-GB", {
          timeZone: this.options.timeZone,
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        }).format(now);
        nextReceipt.activity = { ...structuredClone(request.activity), day, time };
      }
      const envelope: Envelope = { ...current.envelope, data, receipts: [...current.envelope.receipts, nextReceipt] };
      const next = render(current.text, envelope);
      try {
        await this.replace(b.storage.note, current.text, next);
      } catch (e) {
        if (e instanceof DocumentError && e.code === "conflict") e.state = (await this.load(b.id)).state;
        throw e;
      }
      const state: DocumentState = { document: b.id, schema: b.schema, data, exists: true, revision: hash(next) };
      // A failed projection must not turn a committed edit into an ambiguous failure.
      return { state, replayed: false, activityPending: !(await this.mirror(b, envelope.receipts)) };
    });
  }
  private async mirror(b: DocumentBinding, receipts: Receipt[]): Promise<boolean> {
    if (!b.activity) return true;
    let complete = true;
    for (const r of receipts) {
      if (!r.activity) continue;
      try {
        await this.mirrorOne(b, r.operationId, r.activity);
      } catch (e) {
        complete = false;
        console.error(`[documents] activity pending for ${b.id}/${r.operationId}:`, e);
      }
    }
    return complete;
  }
  private async mirrorOne(b: DocumentBinding, operationId: string, a: NonNullable<Receipt["activity"]>): Promise<void> {
    const rel = `${a.day}.md`;
    await this.safePath(rel);
    await ensureDailyNote({ date: a.day, vaultDir: this.options.vaultDir });
    const marker = `<!-- document-event:${hash(b.id + ":" + operationId)} -->`;
    for (let attempt = 0; attempt < 3; attempt++) {
      const text = await this.read(rel);
      if (text === null) continue;
      const matches = [...text.matchAll(ACTIVITY_RE)];
      if (matches.length > 1 || ((text.includes(START) || text.includes(END)) && matches.length !== 1))
        fail("invalid_document", "Malformed daily activity region.");
      const region = matches[0];
      if (region?.[0].split(/\r?\n/).includes(marker)) return;
      const refs = a.references?.map((p) => `[[${p}]]`).join(" · ");
      const entry = `${marker}\n- ${a.time} · ${a.text.replace(/\r?\n/g, "\n  ")}${refs ? `\n  ${refs}` : ""}\n`;
      let next: string;
      if (region) {
        const pos = region.index + region[0].lastIndexOf(END);
        next = text.slice(0, pos) + entry + text.slice(pos);
      } else {
        // The existing attention-thread region MUST remain at the end of the note.
        let pos = findRegion(text)?.start ?? text.length;
        if (pos === text.length && text.length && !text.endsWith("\n")) pos = 0;
        next = text.slice(0, pos) + `${START}\n## Activity\n${entry}${END}\n` + text.slice(pos);
      }
      try {
        await this.replace(rel, text, next);
        return;
      } catch (e) {
        if (!(e instanceof DocumentError) || e.code !== "conflict") throw e;
      }
    }
    fail("conflict", "Daily note kept changing; activity will retry.");
  }
  /** Receipts in canonical notes are sufficient to recover projections after a restart. */
  recoverActivity(): Promise<void> {
    return this.serial(async () => {
      for (const b of this.bindings.values()) {
        try {
          const loaded = await this.load(b.id);
          await this.mirror(b, loaded.envelope.receipts);
        } catch (e) {
          console.error(`[documents] recovery skipped ${b.id}:`, e);
        }
      }
    });
  }
}

/** The bindings file's entries, unchecked: the DocumentStore validates each one. */
export async function loadDocumentBindings(path: string | undefined): Promise<unknown[]> {
  if (!path) return [];
  const bindings: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!Array.isArray(bindings)) throw new Error("Document bindings file must contain an array.");
  return bindings as unknown[];
}
