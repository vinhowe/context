// How the facts about entries themselves change the picture (model.ts applies every fact): made,
// edited, named, filed and unfiled, opened and resolved, crossed off, deleted and restored.
import type { Envelope } from "./events";
import { feel } from "./feel";
import type { Model } from "./model";
import { unfocus } from "./visits";

type EntryFact = "create" | "edit" | "title" | "file" | "unfile" | "open" | "resolve" | "cross" | "delete" | "restore";

export const ENTRY_APPLY: { [K in EntryFact]: (m: Model, ev: Envelope<K>) => void } = {
  create: (m, { at, actor, data }) => {
    if (m.entries.has(data.entry)) return;
    m.entries.set(data.entry, {
      id: data.entry,
      text: data.text,
      attachments: data.attachments ?? [],
      createdAt: at,
      createdBy: actor,
      versions: 1,
      filings: new Map(),
      members: new Set(),
      state: "none",
      activeAt: at,
    });
    m.backlinks.set(data.entry, data.text);
  },
  edit: (m, { at, data }) => {
    const e = m.entries.get(data.entry);
    if (!e) return;
    e.text = data.text;
    m.backlinks.set(e.id, data.text);
    e.versions++;
    e.activeAt = at;
  },
  title: (m, { data }) => {
    const e = m.entries.get(data.entry);
    if (!e) return;
    const t = data.title?.trim();
    if (t) e.title = t;
    else delete e.title;
  },
  file: (m, { at, data }) => {
    const e = m.entries.get(data.entry);
    const t = m.entries.get(data.thread);
    if (!e || !t || e.id === t.id) return;
    if (!e.filings.has(t.id)) {
      e.filings.set(t.id, { thread: t.id, at, ...(data.day ? { day: data.day } : {}) });
      // (Earlier logs said a stance as an entry was filed: it's the entry's, feel.ts.)
      if (data.stance) feel(e, data.stance);
    }
    t.members.add(e.id);
    t.activeAt = at;
  },
  unfile: (m, { data }) => {
    m.entries.get(data.entry)?.filings.delete(data.thread);
    m.entries.get(data.thread)?.members.delete(data.entry);
  },
  open: (m, { at, data }) => {
    const e = m.entries.get(data.entry);
    if (!e) return;
    // (on: false, from earlier logs, kept a thread "out of planning": that distinction is gone, the
    // user 2026-11-23, so it reads as open too.)
    e.state = "open";
    e.outcome = undefined;
    e.activeAt = at;
  },
  resolve: (m, { at, data }) => {
    const e = m.entries.get(data.entry);
    if (!e) return;
    e.state = "resolved";
    e.outcome = data.outcome;
    e.activeAt = at;
  },
  cross: (m, { data }) => {
    const e = m.entries.get(data.entry);
    if (!e) return;
    if (data.on) e.crossed = true;
    else delete e.crossed;
  },
  delete: (m, { at, data }) => {
    const e = m.entries.get(data.entry);
    if (!e) return;
    e.deleted = true;
    if (m.mru[0] === e.id) unfocus(m, { at, thread: e.id, how: "leave" });
    m.mru = m.mru.filter((id) => id !== e.id);
  },
  restore: (m, { data }) => {
    const e = m.entries.get(data.entry);
    if (e) e.deleted = false;
  },
};
