// Undo the event-sourced way: never remove or rewrite facts; append the facts that reverse them.
//
// inverseOf(batch, model) computes, against the model as it is BEFORE the batch applies, the
// drafts that would put things back. Undo appends the inverse; redo appends the inverse of that
// (computed again at undo time). History is linear: a stack, not vim's undo tree.
//
// Navigation (focus / unfocus) is not undone, the way vim's undo leaves your cursor alone.
import { stanceIn, type Draft, type Id, type Model } from "./model";

/** null: some part of the batch can't be reversed, so the batch as a whole isn't undoable. */
export function inverseOf(batch: Draft[], model: Model): Draft[] | null {
  // Everything about an entry created in this batch is covered by deleting it.
  const created = new Set(batch.filter((d) => d.type === "create").map((d) => d.data.entry));
  const isNew = (id: Id) => created.has(id);
  const out: Draft[] = [];

  for (const d of batch) {
    switch (d.type) {
      case "create":
        out.push({ type: "delete", data: { entry: d.data.entry } });
        break;
      case "edit": {
        if (isNew(d.data.entry)) break;
        const e = model.get(d.data.entry);
        if (!e) return null;
        out.push({ type: "edit", data: { entry: e.id, text: e.text } });
        break;
      }
      case "file": {
        if (isNew(d.data.entry) || isNew(d.data.thread)) break;
        const e = model.get(d.data.entry);
        if (!e) return null;
        if (!e.filings.has(d.data.thread)) out.push({ type: "unfile", data: { entry: e.id, thread: d.data.thread } });
        break;
      }
      case "unfile": {
        const e = model.get(d.data.entry);
        const f = e?.filings.get(d.data.thread);
        if (!e || !f) break; // wasn't filed: nothing to put back
        out.push({ type: "file", data: { entry: e.id, thread: f.thread, ...(f.felt ? { stance: f.felt } : {}) } });
        if (f.read !== undefined) out.push({ type: "restance", data: { entry: e.id, thread: f.thread, stance: f.read } });
        break;
      }
      case "restance": {
        if (isNew(d.data.entry)) break;
        const e = model.get(d.data.entry);
        if (!e?.filings.has(d.data.thread)) break;
        out.push({ type: "restance", data: { entry: e.id, thread: d.data.thread, stance: stanceIn(e, d.data.thread) ?? null } });
        break;
      }
      case "open": {
        if (isNew(d.data.entry)) break;
        const e = model.get(d.data.entry);
        if (!e) return null;
        if (e.state === "resolved") out.push({ type: "resolve", data: { entry: e.id, outcome: e.outcome ?? "done" } });
        else if (e.state === "none") return null; // there's no fact for "back to not a pursuit"
        break;
      }
      case "resolve": {
        if (isNew(d.data.entry)) break;
        const e = model.get(d.data.entry);
        if (!e) return null;
        if (e.state === "open") out.push({ type: "open", data: { entry: e.id } });
        else if (e.state === "resolved" && e.outcome) out.push({ type: "resolve", data: { entry: e.id, outcome: e.outcome } });
        else return null;
        break;
      }
      case "delete": {
        const e = model.get(d.data.entry);
        if (e && !e.deleted) out.push({ type: "restore", data: { entry: e.id } });
        break;
      }
      case "restore": {
        const e = model.get(d.data.entry);
        if (e?.deleted) out.push({ type: "delete", data: { entry: e.id } });
        break;
      }
      case "focus":
      case "unfocus":
      case "track":
        break; // navigation
    }
  }
  return out.reverse();
}

/** Does this batch change anything undo cares about (i.e. more than navigation)? */
export function isUndoable(batch: Draft[]): boolean {
  return batch.some((d) => d.type !== "focus" && d.type !== "unfocus" && d.type !== "track");
}
