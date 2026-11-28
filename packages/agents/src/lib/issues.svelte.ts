// Reactive browser-safe issue & copy store synced in real time over note-hub SSE (/issues/stream).
import {
  affectedDependents,
  attachmentName,
  listIssues,
  projectCopy,
  projectIssues,
  readyIssues,
  upstreamProblems,
  verifyQueue,
  wouldCreateCycle,
  type AffectedDependents,
  type CopyDecision,
  type CopyStatus,
  type Issue,
  type IssueAttachment,
  type IssueOp,
  type IssueStatus,
  type IssueThreadRef,
  type UpstreamProblem,
} from "@context/issues/core";
import { SvelteSet } from "svelte/reactivity";
import {
  blockedIssues,
  buildCreateIssueOp,
  defaultBuildCommit,
  formatIssueDraft,
  ISSUE_TABS,
  newOpId,
  normalizeHubBase,
  nowIso,
  parseStreamOps,
  sha256Hex,
  type CreateIssueInput,
  type IssueTab,
} from "./issues-helpers";
import { fetchVerifyStatuses, pruneStaleVerifyStatuses, type BuildInfo, type VerifyBuildStatus } from "./verify-status";

type IssuesConnection = "idle" | "connecting" | "live" | "offline";

class IssuesClient {
  ops = $state<IssueOp[]>([]);
  connection = $state<IssuesConnection>("idle");
  baseUrl = $state("");
  verifyStatuses = $state<Record<string, VerifyBuildStatus>>({});
  buildCommit: string | undefined = defaultBuildCommit();

  #buildInfo: BuildInfo | null = null;
  #verifyEpoch = 0;
  #syncedVerifyEpoch = -1;
  #verifyTimer: ReturnType<typeof setTimeout> | null = null;
  #cursor = 0;
  #seen = new SvelteSet<string>();
  #source: EventSource | null = null;
  #device = "agents-ui";
  #actor = "vin";

  readonly byId = $derived(projectIssues(this.ops));
  readonly copyDecisions = $derived(projectCopy(this.ops));
  readonly verify = $derived(verifyQueue(this.byId));
  readonly ready = $derived(readyIssues(this.byId));
  readonly active = $derived(listIssues(this.byId, { status: "in_progress" }));
  readonly blocked = $derived(blockedIssues(this.byId));
  readonly later = $derived(listIssues(this.byId, { status: "later" }));
  readonly all = $derived(listIssues(this.byId, undefined, true));
  readonly copyList = $derived([...this.copyDecisions.values()].toSorted((a, b) => b.at.localeCompare(a.at)));

  issuesForTab(tab: Exclude<IssueTab, "copy">): Issue[] {
    if (tab === "verify") return this.verify;
    if (tab === "ready") return this.ready;
    if (tab === "active") return this.active;
    if (tab === "blocked") return this.blocked;
    if (tab === "later") return this.later;
    return this.all;
  }

  countForTab(tab: IssueTab): number {
    return tab === "copy" ? this.copyList.length : this.issuesForTab(tab).length;
  }

  upstreamFor(id: string): UpstreamProblem[] {
    const issue = this.byId.get(id);
    return issue ? upstreamProblems(issue, this.byId) : [];
  }

  dependentsOf(id: string): Issue[] {
    return [...this.byId.values()].filter((i) => i.blockedBy.includes(id));
  }

  verifyStatusFor(id: string): VerifyBuildStatus | null {
    return this.verifyStatuses[id] ?? null;
  }

  setBuildInfo(info: BuildInfo | null): void {
    const changed = info?.runningSha !== this.#buildInfo?.runningSha || info?.stagedSha !== this.#buildInfo?.stagedSha;
    this.#buildInfo = info;
    if (changed) this.#bumpVerifyEpoch();
    if (info?.runningSha) this.buildCommit = info.runningSha;
    this.#scheduleVerifyRefresh();
  }

  assetUrl(att: Pick<IssueAttachment, "sha" | "ext">): string {
    return `${this.baseUrl}/issues/assets/${attachmentName(att)}`;
  }

  connect(baseUrl: string): () => void {
    const clean = normalizeHubBase(baseUrl);
    this.baseUrl = clean;
    this.#closeStream();
    if (typeof EventSource === "undefined") return () => undefined;
    this.connection = "connecting";
    const source = new EventSource(`${clean}/issues/stream?after=${String(this.#cursor)}`);
    this.#source = source;
    source.addEventListener("open", () => {
      if (this.#source !== source) return;
      this.connection = "live";
      this.#bumpVerifyEpoch();
      this.#scheduleVerifyRefresh();
    });
    source.addEventListener("ops", (event: MessageEvent<string>) => {
      const parsed = parseStreamOps(event.data);
      if (!parsed) return;
      this.#mergeOps(parsed.ops);
      if (parsed.cursor > this.#cursor) this.#cursor = parsed.cursor;
      this.connection = "live";
      this.#scheduleVerifyRefresh();
    });
    source.addEventListener("deployments", () => {
      this.#bumpVerifyEpoch();
      this.#scheduleVerifyRefresh();
    });
    source.addEventListener("error", () => {
      if (this.#source === source) this.connection = "offline";
    });
    return () => {
      if (this.#source === source) this.#closeStream();
    };
  }

  async uploadAsset(bytes: Uint8Array, rawExt: string): Promise<IssueAttachment | null> {
    if (bytes.byteLength === 0) return null;
    const ext = /^[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : "png";
    const sha = await sha256Hex(bytes);
    const name = `${sha}.${ext}`;
    const url = `${this.baseUrl}/issues/assets/${name}`;
    try {
      const head = await fetch(url, { method: "HEAD" });
      if (!head.ok) {
        const put = await fetch(url, { method: "PUT", body: new Uint8Array(bytes) });
        if (!put.ok) return null;
      }
      return { sha, ext };
    } catch {
      return null;
    }
  }

  async attach(id: string, attachment: IssueAttachment): Promise<void> {
    await this.#emit({ ...this.#opBase(), issueId: id, type: "attach", attachment });
  }

  async create(input: CreateIssueInput): Promise<string | null> {
    const op = buildCreateIssueOp(input, { actor: this.#actor, device: this.#device, commit: this.buildCommit });
    if (!op) return null;
    await this.#emit(op);
    return op.issueId;
  }

  async setStatus(id: string, status: IssueStatus, options?: { note?: string; commit?: string }): Promise<void> {
    const cleanNote = options?.note?.trim();
    const cleanCommit = options?.commit?.trim();
    await this.#emit({
      ...this.#opBase(),
      issueId: id,
      type: "update",
      status,
      ...(cleanNote ? { note: cleanNote } : {}),
      ...(cleanCommit ? { commit: cleanCommit } : {}),
    });
  }

  async reject(id: string, note: string): Promise<AffectedDependents> {
    await this.setStatus(id, "open", { note });
    return affectedDependents(id, this.byId);
  }

  async toggleLater(id: string): Promise<IssueStatus | null> {
    const issue = this.byId.get(id);
    if (!issue) return null;
    const next: IssueStatus = issue.status === "later" ? "open" : "later";
    await this.setStatus(id, next);
    return next;
  }

  async toggleBlocker(id: string, blockerId: string): Promise<"added" | "removed" | "cycle"> {
    const issue = this.byId.get(id);
    if (!issue) return "cycle";
    const exists = issue.blockedBy.includes(blockerId);
    if (!exists && wouldCreateCycle(this.byId, id, blockerId)) return "cycle";
    await this.#emit({
      ...this.#opBase(),
      issueId: id,
      type: exists ? "unlink" : "link",
      kind: "blockedBy",
      targetId: blockerId,
    });
    return exists ? "removed" : "added";
  }

  async edit(id: string, patch: { title?: string; body?: string; app?: string | null }): Promise<void> {
    const title = patch.title?.trim();
    await this.#emit({
      ...this.#opBase(),
      issueId: id,
      type: "update",
      ...(title ? { title } : {}),
      ...(patch.body !== undefined ? { body: patch.body } : {}),
      ...(patch.app !== undefined ? { app: patch.app } : {}),
    });
  }

  async addNote(id: string, text: string): Promise<void> {
    const clean = text.trim();
    if (!clean) return;
    await this.#emit({ ...this.#opBase(), issueId: id, type: "note", text: clean });
  }

  async linkThread(id: string, thread: IssueThreadRef): Promise<void> {
    await this.#emit({ ...this.#opBase(), issueId: id, type: "update", thread });
  }

  async saveCopy(copyId: string, status: CopyStatus, template?: string): Promise<void> {
    await this.#emit({
      ...this.#opBase(),
      type: "copy",
      copyId,
      status,
      ...(template !== undefined ? { template } : {}),
    });
  }

  #opBase() {
    return { opId: newOpId(), at: nowIso(), actor: this.#actor, device: this.#device };
  }

  #closeStream(): void {
    this.#source?.close();
    this.#source = null;
    if (this.#verifyTimer) {
      clearTimeout(this.#verifyTimer);
      this.#verifyTimer = null;
    }
  }

  #bumpVerifyEpoch(): void {
    this.#verifyEpoch += 1;
    if (this.verify.length === 0) {
      this.verifyStatuses = {};
      this.#syncedVerifyEpoch = this.#verifyEpoch;
    }
  }

  #scheduleVerifyRefresh(): void {
    if (this.#verifyTimer) clearTimeout(this.#verifyTimer);
    this.#verifyTimer = setTimeout(() => {
      this.#verifyTimer = null;
      void this.#refreshVerifyStatuses();
    }, 60);
  }

  async #refreshVerifyStatuses(): Promise<void> {
    if (typeof fetch === "undefined" || this.verify.length === 0) return;
    const reqBuildInfo = this.#buildInfo;
    const epoch = this.#verifyEpoch;
    const next = await fetchVerifyStatuses(this.baseUrl, reqBuildInfo);
    if (!next || this.#buildInfo !== reqBuildInfo || this.#verifyEpoch !== epoch) return;
    if (epoch !== this.#syncedVerifyEpoch) {
      this.#syncedVerifyEpoch = epoch;
      this.verifyStatuses = next;
    } else {
      this.verifyStatuses = { ...this.verifyStatuses, ...next };
    }
  }

  #mergeOps(incoming: readonly IssueOp[]): void {
    const fresh: IssueOp[] = [];
    for (const op of incoming) {
      if (this.#seen.has(op.opId)) continue;
      this.#seen.add(op.opId);
      fresh.push(op);
    }
    if (fresh.length === 0) return;
    const pruned = pruneStaleVerifyStatuses(this.verifyStatuses, fresh);
    if (pruned) this.verifyStatuses = pruned;
    this.ops = [...this.ops, ...fresh];
  }

  async #emit(op: IssueOp): Promise<void> {
    this.#mergeOps([op]);
    if (op.type === "update" && (op.status === "verify" || op.app !== undefined)) this.#scheduleVerifyRefresh();
    try {
      const res = await fetch(`${this.baseUrl}/issues/ops`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ops: [op] }),
      });
      if (res.ok) this.connection = "live";
    } catch {
      this.connection = "offline";
    }
  }
}

export const issuesStore = new IssuesClient();
export { formatIssueDraft, ISSUE_TABS, type IssueTab };
export type { BuildInfo, CopyDecision, Issue, IssueThreadRef, VerifyBuildStatus };
