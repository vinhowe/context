/**
 * Reactive controller for `#` issue-reference autocomplete and live-preview pills,
 * shared by `IssuePromptEditor` and `Composer`.
 */
import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { Issue } from "@context/issues/core";

import type { TextEdit } from "./issueAttachments";
import type { MentionKeyAction } from "./issueCommit";
import { openIssueRef } from "./issueNav";
import { createIssueRefLiveExtension, refreshIssueRefs } from "./issueRefLive";
import {
  ISSUE_REF_PREFIX_RE,
  buildIssueRefCandidates,
  createIssueRefQueryExtension,
  issueRefReplacement,
  popupAnchorCoords,
  type ActiveIssueRefQuery,
  type PopupAnchorCoords,
} from "./issueRefs";
import { issuesStore } from "./issues.svelte";

export interface IssueRefControllerOptions {
  readonly getView: () => EditorView | undefined;
  readonly getWrap: () => HTMLElement | undefined;
  readonly getCurrentIssueId?: () => string | null;
  readonly applyEdit: (edit: TextEdit) => void;
  readonly aboveDefault?: boolean;
}

export class IssueRefController {
  #query = $state<ActiveIssueRefQuery | null>(null);
  #dismissedFrom = $state<number | null>(null);
  index = $state(0);
  position = $state<PopupAnchorCoords>({ left: 0, top: 28, above: false });

  readonly #opts: IssueRefControllerOptions;
  readonly extensions: readonly Extension[];

  constructor(opts: IssueRefControllerOptions) {
    this.#opts = opts;
    if (opts.aboveDefault) this.position = { left: 0, top: 28, above: true };
    this.extensions = [
      createIssueRefQueryExtension((next) => this.#handleQuery(next)),
      createIssueRefLiveExtension({
        resolveIssue: (id) => issuesStore.byId.get(id),
        onNavigate: openIssueRef,
      }),
    ];
  }

  get active(): ActiveIssueRefQuery | null {
    return this.#query && this.#query.from !== this.#dismissedFrom ? this.#query : null;
  }

  get candidates(): readonly Issue[] {
    const active = this.active;
    if (!active) return [];
    const currentId = this.#opts.getCurrentIssueId?.() ?? null;
    return buildIssueRefCandidates(issuesStore.byId, currentId, active.query);
  }

  get isOpen(): boolean {
    return this.active !== null && this.candidates.length > 0;
  }

  clear(): void {
    this.#query = this.#dismissedFrom = null;
  }

  pick(issue: Issue): void {
    const active = this.active;
    this.clear();
    if (!active) return;
    const view = this.#opts.getView();
    const doc = view ? view.state.doc.toString() : "";
    this.#opts.applyEdit(issueRefReplacement(doc, active, issue.id));
  }

  applyKey(action: MentionKeyAction): void {
    const list = this.candidates;
    if (list.length === 0) return;
    if (action === "next") this.index = (this.index + 1) % list.length;
    else if (action === "prev") this.index = (this.index - 1 + list.length) % list.length;
    else if (action === "dismiss" && this.active) this.#dismissedFrom = this.active.from;
    else if (action === "pick") {
      const picked = list[this.index] ?? list[0];
      if (picked) this.pick(picked);
    }
  }

  syncLive(): void {
    const count = issuesStore.ops.length;
    const view = this.#opts.getView();
    if (count >= 0 && view && ISSUE_REF_PREFIX_RE.test(view.state.doc.toString())) {
      view.dispatch({ effects: refreshIssueRefs.of(undefined) });
    }
  }

  #handleQuery(next: ActiveIssueRefQuery | null): void {
    if (!next) {
      this.clear();
      return;
    }
    if (this.#dismissedFrom !== null && next.from !== this.#dismissedFrom) this.#dismissedFrom = null;
    if (next.query !== this.#query?.query || next.from !== this.#query.from) this.index = 0;
    this.#query = next;
    const coords = popupAnchorCoords(this.#opts.getView(), this.#opts.getWrap(), next.from);
    if (coords) this.position = coords;
  }
}
