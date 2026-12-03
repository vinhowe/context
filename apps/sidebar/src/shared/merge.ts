// Pure atomic thread-merge fact builder: moves a thread's members, notes body, and thread-scoped
// pins into another thread and deletes the source thread in one undoable batch.
import { bodyOf, withBody, type Draft, type Entry, type Id, type Model } from "./model";
import { pinOf } from "./pins";

/** Whether `thread` can be merged into another thread (date buffers cannot be deleted/merged away). */
export function canMergeThread(model: Model, thread: Entry | undefined): thread is Entry {
  return !!thread && !thread.deleted && !model.buffers.has(thread.id);
}

function memberMergeDrafts(model: Model, source: Entry, target: Entry): Draft[] {
  const drafts: Draft[] = [];
  for (const memberId of source.members) {
    const member = model.get(memberId);
    if (memberId === target.id || !member || member.deleted) continue;
    if (!target.members.has(memberId)) {
      drafts.push({ type: "file", data: { entry: memberId, thread: target.id } });
    }
    drafts.push({ type: "unfile", data: { entry: memberId, thread: source.id } });
    const pin = pinOf(model, memberId, source.id);
    if (pin && !pinOf(model, memberId, target.id)) {
      drafts.push({ type: "pin", data: { entry: memberId, thread: target.id, until: pin.until } });
    }
  }
  return drafts;
}

function bodyMergeDraft(source: Entry, target: Entry): Draft | null {
  const sourceBody = bodyOf(source).trim();
  if (!sourceBody) return null;
  const targetBody = bodyOf(target).trim();
  const combined = targetBody ? `${targetBody}\n\n${sourceBody}` : sourceBody;
  return { type: "edit", data: { entry: target.id, text: withBody(target, combined) } };
}

/** Pure fact builder for merging `sourceId` into `targetId`. Empty array when invalid/no-op. */
export function mergeThreadDrafts(model: Model, sourceId: Id, targetId: Id): Draft[] {
  if (sourceId === targetId) return [];
  const source = model.get(sourceId);
  const target = model.get(targetId);
  if (!canMergeThread(model, source) || !target || target.deleted) return [];
  const body = bodyMergeDraft(source, target);
  return [
    ...memberMergeDrafts(model, source, target),
    ...(body ? [body] : []),
    { type: "delete", data: { entry: sourceId } },
  ];
}
