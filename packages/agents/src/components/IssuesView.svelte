<script lang="ts">
  import { nav } from "../keys/nav.svelte";
  import { reveal } from "../keys/reveal";
  import { TAB_LABELS, tabForStatus, type IssuePromptMode, type PromptImage } from "../lib/issues-helpers";
  import {
    ISSUE_TABS,
    issuesStore,
    type CopyDecision,
    type Issue,
    type IssueTab,
    type IssueThreadRef,
  } from "../lib/issues.svelte";
  import { route } from "../lib/route.svelte";
  import IssueDetail from "./IssueDetail.svelte";
  import IssuesHeader from "./IssuesHeader.svelte";
  import IssueList from "./IssueList.svelte";
  import IssuePromptBar from "./IssuePromptBar.svelte";

  const {
    tab,
    initialIssueId,
    onSpawn,
    onOpenThread,
    onCapture,
    onRestartToUpdate,
  }: {
    tab: IssueTab;
    initialIssueId?: string | undefined;
    onSpawn: (issue: Issue) => void;
    onOpenThread: (ref: IssueThreadRef) => void;
    onCapture?: (() => Promise<PromptImage | null>) | undefined;
    onRestartToUpdate?: (() => void) | undefined;
  } = $props();

  let promptMode = $state<IssuePromptMode | null>(null);
  let listEl: HTMLElement | undefined = $state();

  const issueRows = $derived(tab === "copy" ? [] : issuesStore.issuesForTab(tab));
  const copyRows = $derived(tab === "copy" ? issuesStore.copyList : []);
  const ids = $derived(tab === "copy" ? copyRows.map((c) => `copy:${c.copyId}`) : issueRows.map((i) => i.id));
  const cursor = $derived(nav.cursor("issues"));
  const active = $derived(nav.isActive("issues"));

  const selectedIssue = $derived<Issue | null>(
    tab === "copy" ? null : (issueRows.find((i) => i.id === cursor) ?? issueRows[0] ?? null),
  );
  const selectedCopy = $derived<CopyDecision | null>(
    tab === "copy" ? (copyRows.find((c) => `copy:${c.copyId}` === cursor) ?? copyRows[0] ?? null) : null,
  );

  function switchTab(next: IssueTab, focusId?: string): void {
    route.openIssues(next, focusId);
    if (focusId) nav.place("issues", focusId);
  }

  function stepTab(delta: number): void {
    const idx = ISSUE_TABS.indexOf(tab);
    const next = ISSUE_TABS[(idx + delta + ISSUE_TABS.length) % ISSUE_TABS.length];
    if (next) switchTab(next);
  }

  function selectIssueById(id: string): void {
    const target = issuesStore.byId.get(id);
    if (!target) return;
    if (tab === "copy" || !issueRows.some((i) => i.id === id)) route.openIssues(tabForStatus(target.status), id);
    nav.point("issues", id);
  }

  function openSelected(issue: Issue | null): void {
    const latest = issue?.threads?.at(-1);
    if (latest) onOpenThread(latest);
    else if (issue) nav.message = "No linked thread yet — press s to spawn one";
  }

  async function approveSelected(issue: Issue | null, copyItem: CopyDecision | null): Promise<void> {
    if (copyItem) {
      await issuesStore.saveCopy(copyItem.copyId, "approved");
      nav.message = `Approved copy ${copyItem.copyId}`;
      return;
    }
    if (!issue) return;
    await issuesStore.setStatus(issue.id, "closed");
    nav.message = `Closed ${issue.id}`;
  }

  async function parkSelected(issue: Issue | null): Promise<void> {
    if (!issue) return;
    const next = await issuesStore.toggleLater(issue.id);
    if (next) nav.message = next === "later" ? `Parked ${issue.id} for later` : `Promoted ${issue.id} to open`;
  }

  function openBlockersPicker(issue: Issue | null): void {
    if (!issue) return;
    const candidates = [...issuesStore.byId.values()].filter((c) => c.id !== issue.id && c.status !== "dismissed");
    if (candidates.length === 0) {
      nav.message = "No other issues to link";
      return;
    }
    nav.openPicker({
      title: `Blockers for ${issue.id}`,
      items: candidates.map((c) => ({
        value: c.id,
        label: `${issue.blockedBy.includes(c.id) ? "[x] " : ""}${c.id} ${c.title}`,
        detail: c.status,
      })),
      onPick: (blockerId) => {
        void issuesStore.toggleBlocker(issue.id, blockerId).then((res) => {
          nav.message =
            res === "cycle"
              ? "Skipped: would create a cycle"
              : res === "added"
                ? `${issue.id} blocked by ${blockerId}`
                : `Unblocked ${issue.id} from ${blockerId}`;
        });
      },
    });
  }

  function openFilterPicker(): void {
    const tabItems = ISSUE_TABS.map((t) => ({
      value: `tab:${t}`,
      label: `Tab: ${TAB_LABELS[t]}`,
      detail: String(issuesStore.countForTab(t)),
    }));
    const issueItems = issuesStore.all.map((i) => ({
      value: `issue:${i.id}`,
      label: `${i.id} ${i.title}`,
      detail: i.status,
    }));
    nav.openPicker({
      title: "Jump to issue or tab",
      items: [...tabItems, ...issueItems],
      onPick: (value) => {
        if (value.startsWith("tab:")) switchTab(value.slice(4) as IssueTab);
        else if (value.startsWith("issue:")) selectIssueById(value.slice(6));
      },
    });
  }

  function confirmDismiss(issue: Issue | null): void {
    if (!issue) return;
    nav.ask(`Dismiss ${issue.id} (${issue.title})? y/n`, () => {
      void issuesStore.setStatus(issue.id, "dismissed").then(() => {
        nav.message = `Dismissed ${issue.id}`;
      });
    });
  }

  async function applyExistingPrompt(
    mode: Exclude<IssuePromptMode, { readonly kind: "new" }>,
    payload: { title: string; body: string },
  ): Promise<void> {
    if (mode.kind === "edit") {
      await issuesStore.edit(mode.issueId, { title: payload.title, body: payload.body });
      nav.message = `Updated ${mode.issueId}`;
    } else if (mode.kind === "reject") {
      const affected = await issuesStore.reject(mode.issueId, payload.title);
      const warnCount = affected.stale.length + affected.closed.length;
      nav.message =
        warnCount > 0
          ? `Reopened ${mode.issueId} (${String(warnCount)} downstream affected)`
          : `Reopened ${mode.issueId}`;
    } else {
      await issuesStore.addNote(mode.issueId, payload.title);
      nav.message = `Added note to ${mode.issueId}`;
    }
  }

  function openNewPrompt(defaultBlocked = false): void {
    const blocker = selectedIssue ? { id: selectedIssue.id, title: selectedIssue.title } : undefined;
    promptMode = {
      kind: "new",
      defaultLater: tab === "later",
      ...(blocker ? { blocker, defaultBlocked } : {}),
    };
  }

  async function createFromPrompt(
    payload: { title: string; body: string; later: boolean; blockedBy?: string[] },
    attachment: Awaited<ReturnType<typeof issuesStore.uploadAsset>>,
  ): Promise<void> {
    const id = await issuesStore.create({
      title: payload.title,
      ...(payload.body ? { body: payload.body } : {}),
      status: payload.later ? "later" : "open",
      ...(payload.blockedBy?.length ? { blockedBy: payload.blockedBy } : {}),
      ...(attachment ? { attachments: [attachment] } : {}),
    });
    if (!id) return;
    const blocker = payload.blockedBy?.[0];
    nav.message = blocker ? `Created ${id} (blocked by ${blocker})` : `Created ${id}`;
    selectIssueById(id);
  }

  async function handlePromptSubmit(payload: {
    title: string;
    body: string;
    later: boolean;
    blockedBy?: string[];
    image?: PromptImage;
    keepOpen?: boolean;
  }): Promise<void> {
    const mode = promptMode;
    if (!mode) return;
    if (!payload.keepOpen) promptMode = null;
    const attachment = payload.image ? await issuesStore.uploadAsset(payload.image.bytes, payload.image.ext) : null;
    if (mode.kind === "new") {
      await createFromPrompt(payload, attachment);
      return;
    }
    await applyExistingPrompt(mode, payload);
    if (attachment) await issuesStore.attach(mode.issueId, attachment);
  }

  let placedInitial: string | null = null;
  $effect(() => {
    if (!initialIssueId || initialIssueId === placedInitial) return;
    if (!issuesStore.byId.has(initialIssueId)) return;
    placedInitial = initialIssueId;
    selectIssueById(initialIssueId);
  });

  $effect(() => {
    if (initialIssueId && placedInitial !== initialIssueId) return;
    const id = selectedIssue?.id;
    if (id) route.rememberIssue(id);
  });

  $effect(() =>
    nav.register("issues", {
      ids: () => ids,
      reveal: (id) => {
        if (listEl) reveal(listEl, id);
      },
      actions: {
        openIssue: () => openSelected(selectedIssue),
        spawnIssue: () => {
          if (selectedIssue) onSpawn(selectedIssue);
        },
        approveIssue: () => void approveSelected(selectedIssue, selectedCopy),
        rejectIssue: () => {
          if (selectedIssue) promptMode = { kind: "reject", issueId: selectedIssue.id, title: selectedIssue.title };
        },
        parkIssue: () => void parkSelected(selectedIssue),
        blockIssue: () => openBlockersPicker(selectedIssue),
        newIssue: () => openNewPrompt(false),
        newBlockedIssue: () => openNewPrompt(true),
        editIssue: () => {
          if (selectedIssue) {
            promptMode = {
              kind: "edit",
              issueId: selectedIssue.id,
              title: selectedIssue.title,
              body: selectedIssue.body ?? "",
            };
          }
        },
        noteIssue: () => {
          if (selectedIssue) promptMode = { kind: "note", issueId: selectedIssue.id, title: selectedIssue.title };
        },
        filterIssues: () => openFilterPicker(),
        tabNext: () => stepTab(1),
        tabPrev: () => stepTab(-1),
        dismissIssue: () => confirmDismiss(selectedIssue),
      },
    }),
  );
</script>

<IssuesHeader {tab} onSelectTab={(next: IssueTab) => switchTab(next)} onNew={() => openNewPrompt(false)} />

{#if promptMode}
  <IssuePromptBar mode={promptMode} {onCapture} onSubmit={handlePromptSubmit} onCancel={() => (promptMode = null)} />
{/if}

<div
  class="grid min-h-0 flex-1 grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]"
  role="group"
  aria-label="Issues"
  data-active={active || undefined}
  onpointerdown={() => nav.focus("issues")}
>
  <IssueList
    {tab}
    {issueRows}
    {copyRows}
    {cursor}
    {active}
    onListEl={(el: HTMLElement | undefined) => {
      listEl = el;
    }}
    onOpen={openSelected}
  />
  <IssueDetail
    issue={selectedIssue}
    copyItem={selectedCopy}
    {onSpawn}
    {onOpenThread}
    onSelectIssue={selectIssueById}
    onApprove={(i: Issue) => void approveSelected(i, null)}
    onReject={(i: Issue) => (promptMode = { kind: "reject", issueId: i.id, title: i.title })}
    onPark={(i: Issue) => void parkSelected(i)}
    onBlock={(i: Issue) => openBlockersPicker(i)}
    onEdit={(i: Issue) => (promptMode = { kind: "edit", issueId: i.id, title: i.title, body: i.body ?? "" })}
    onNote={(i: Issue) => (promptMode = { kind: "note", issueId: i.id, title: i.title })}
    onApproveCopy={(c: CopyDecision) => void approveSelected(null, c)}
    {onRestartToUpdate}
  />
</div>
