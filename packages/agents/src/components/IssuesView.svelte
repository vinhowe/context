<script lang="ts">
  import { nav } from "../keys/nav.svelte";
  import { reveal } from "../keys/reveal";
  import { getIssuePromptDraft, setIssuePromptDraft, type IssuePromptDraft } from "../lib/drafts";
  import { countIssuesByApp, issueAppOf, type IssueAppId } from "../lib/issueApps";
  import { approveIssueOrCopy, confirmDismissIssue, parkIssue, submitIssuePrompt } from "../lib/issues-actions";
  import {
    tabForIssue,
    type IssuePromptMode,
    type IssuePromptSubmitPayload,
    type PromptImage,
  } from "../lib/issues-helpers";
  import { openIssueBlockersPicker, openIssueFilterPicker } from "../lib/issues-pickers";
  import {
    ISSUE_TABS,
    issuesStore,
    type CopyDecision,
    type Issue,
    type IssueTab,
    type IssueThreadRef,
  } from "../lib/issues.svelte";
  import { layout, startEscapeListener } from "../lib/layout.svelte";
  import { mruStore } from "../lib/mru.svelte";
  import { route } from "../lib/route.svelte";
  import { cn } from "../lib/utils";
  import { groupVerifyIssues, verifyBucketFor, visibleVerifyIssues } from "../lib/verify-groups";
  import IssueDetail from "./IssueDetail.svelte";
  import IssueList from "./IssueList.svelte";
  import IssuePromptBar from "./IssuePromptBar.svelte";
  import IssuesHeader from "./IssuesHeader.svelte";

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

  const savedPrompt = getIssuePromptDraft();
  let promptMode = $state<IssuePromptMode | null>(savedPrompt?.mode ?? null);
  let restoredDraft = $state<IssuePromptDraft | null>(savedPrompt);
  let promptAutoFocus = $state(false);
  let promptFocusSeq = $state(0);
  let citeIntoPrompt: ((att: Issue["attachments"][number]) => void) | undefined;
  let listEl: HTMLElement | undefined = $state();
  let appFilter = $state<IssueAppId | null>(null);
  let stagedOverride = $state<boolean | null>(null);
  let notDeployedExpanded = $state(false);
  let detailOpen = $state(false);

  const compact = $derived(layout.issuesCompact);
  const showList = $derived(!compact || !detailOpen);
  const showDetail = $derived(!compact || detailOpen);

  const tabRows = $derived(tab === "copy" ? [] : issuesStore.issuesForTab(tab));
  const appCounts = $derived(countIssuesByApp(tabRows));
  const issueRows = $derived(appFilter ? tabRows.filter((i) => issueAppOf(i) === appFilter) : tabRows);
  const verifyGroups = $derived(
    tab === "verify" ? groupVerifyIssues(issueRows, issuesStore.verifyStatuses, appFilter) : null,
  );
  const verifyExpanded = $derived({
    staged: stagedOverride ?? (verifyGroups !== null && verifyGroups.live.length === 0),
    notDeployed: notDeployedExpanded,
  });
  const visibleRows = $derived(verifyGroups ? visibleVerifyIssues(verifyGroups, verifyExpanded) : issueRows);
  const copyRows = $derived(tab === "copy" ? issuesStore.copyList : []);
  const ids = $derived(tab === "copy" ? copyRows.map((c) => `copy:${c.copyId}`) : visibleRows.map((i) => i.id));
  const cursor = $derived(nav.cursor("issues"));
  const active = $derived(nav.isActive("issues"));

  const selectedIssue = $derived<Issue | null>(
    tab === "copy" ? null : (visibleRows.find((i) => i.id === cursor) ?? visibleRows[0] ?? issueRows[0] ?? null),
  );
  const selectedCopy = $derived<CopyDecision | null>(
    tab === "copy" ? (copyRows.find((c) => `copy:${c.copyId}` === cursor) ?? copyRows[0] ?? null) : null,
  );

  function switchTab(next: IssueTab, focusId?: string): void {
    detailOpen = Boolean(focusId);
    route.openIssues(next, focusId);
    if (focusId) nav.place("issues", focusId);
  }

  function stepTab(delta: number): void {
    const idx = ISSUE_TABS.indexOf(tab);
    const next = ISSUE_TABS[(idx + delta + ISSUE_TABS.length) % ISSUE_TABS.length];
    if (next) switchTab(next);
  }

  function toggleVerifyBucket(bucket: "staged" | "notDeployed"): void {
    if (bucket === "staged") stagedOverride = !verifyExpanded.staged;
    else notDeployedExpanded = !notDeployedExpanded;
  }

  function selectIssueById(id: string): void {
    const target = issuesStore.byId.get(id);
    if (!target) return;
    if (appFilter && issueAppOf(target) !== appFilter) appFilter = null;
    if (tab === "copy" || !tabRows.some((i) => i.id === id)) {
      route.openIssues(tabForIssue(target, issuesStore.byId), id);
    }
    if (target.status === "verify") {
      const bucket = verifyBucketFor(issuesStore.verifyStatusFor(id), appFilter);
      if (bucket === "staged") stagedOverride = true;
      else if (bucket === "not_deployed") notDeployedExpanded = true;
    }
    nav.point("issues", id);
    if (compact) detailOpen = true;
  }

  function handleOpenAction(): void {
    if (compact && !detailOpen) {
      if (selectedIssue || selectedCopy) detailOpen = true;
      return;
    }
    openSelected(selectedIssue);
  }

  function openSelected(issue: Issue | null): void {
    const latest = issue?.threads?.at(-1);
    if (latest) onOpenThread(latest);
    else if (issue) nav.message = "No linked thread yet — press s to spawn one";
  }

  function openPrompt(mode: IssuePromptMode): void {
    restoredDraft = null;
    promptAutoFocus = true;
    promptMode = mode;
    promptFocusSeq += 1;
  }

  function openEditPrompt(issue: Issue): void {
    openPrompt({
      kind: "edit",
      issueId: issue.id,
      title: issue.title,
      body: issue.body ?? "",
      app: issueAppOf(issue),
    });
  }

  function closePrompt(): void {
    promptMode = null;
    restoredDraft = null;
    setIssuePromptDraft(null);
  }

  function openNewPrompt(defaultBlocked = false): void {
    if (promptMode?.kind === "new") {
      promptFocusSeq += 1;
      return;
    }
    const blocker = selectedIssue ? { id: selectedIssue.id, title: selectedIssue.title } : undefined;
    openPrompt({
      kind: "new",
      defaultLater: tab === "later",
      ...(appFilter ? { defaultApp: appFilter } : {}),
      ...(blocker ? { blocker, defaultBlocked } : {}),
    });
  }

  async function handlePromptSubmit(payload: IssuePromptSubmitPayload): Promise<void> {
    const mode = promptMode;
    if (!mode) return;
    if (!payload.keepOpen) closePrompt();
    await submitIssuePrompt(mode, payload, selectIssueById);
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

  const detailDismissable = (): boolean =>
    promptMode === null &&
    !nav.picker &&
    !nav.help &&
    !nav.confirm &&
    mruStore.mode === "closed" &&
    !layout.sidebarOverlay;

  $effect(() => {
    if (!compact) detailOpen = false;
    else if (detailOpen) return startEscapeListener(detailDismissable, () => (detailOpen = false));
  });

  $effect(() =>
    nav.register("issues", {
      ids: () => ids,
      reveal: (id) => {
        if (listEl) reveal(listEl, id);
      },
      actions: {
        openIssue: handleOpenAction,
        backToList: () => {
          if (compact && detailOpen) detailOpen = false;
        },
        spawnIssue: () => {
          if (selectedIssue) onSpawn(selectedIssue);
        },
        approveIssue: () => void approveIssueOrCopy(selectedIssue, selectedCopy),
        rejectIssue: () => {
          if (selectedIssue) openPrompt({ kind: "reject", issueId: selectedIssue.id, title: selectedIssue.title });
        },
        parkIssue: () => void parkIssue(selectedIssue),
        blockIssue: () => openIssueBlockersPicker(selectedIssue),
        newIssue: () => openNewPrompt(false),
        newBlockedIssue: () => openNewPrompt(true),
        editIssue: () => {
          if (selectedIssue) openEditPrompt(selectedIssue);
        },
        noteIssue: () => {
          if (selectedIssue) openPrompt({ kind: "note", issueId: selectedIssue.id, title: selectedIssue.title });
        },
        filterIssues: () =>
          openIssueFilterPicker({
            onTab: switchTab,
            onIssue: selectIssueById,
            onApp: (next) => (appFilter = next),
            currentApp: appFilter,
            tabRows,
          }),
        tabNext: () => stepTab(1),
        tabPrev: () => stepTab(-1),
        dismissIssue: () => confirmDismissIssue(selectedIssue),
      },
    }),
  );
</script>

<IssuesHeader
  {tab}
  {appFilter}
  {appCounts}
  tabTotal={tabRows.length}
  onSelectTab={(next: IssueTab) => switchTab(next)}
  onSelectApp={(next: IssueAppId | null) => {
    appFilter = next;
    detailOpen = false;
  }}
  onNew={() => openNewPrompt(false)}
/>

{#if promptMode}
  <IssuePromptBar
    mode={promptMode}
    initialDraft={restoredDraft}
    autoFocus={promptAutoFocus}
    focusSeq={promptFocusSeq}
    onDraftChange={(draft: IssuePromptDraft) => {
      restoredDraft = draft;
      setIssuePromptDraft(draft);
    }}
    {onCapture}
    onCiteReady={(fn: ((att: Issue["attachments"][number]) => void) | undefined) => {
      citeIntoPrompt = fn;
    }}
    onSubmit={handlePromptSubmit}
    onCancel={closePrompt}
  />
{/if}

<div
  class={cn("grid min-h-0 flex-1", compact ? "grid-cols-1" : "grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]")}
  role="group"
  aria-label="Issues"
  data-issues-layout={compact ? (detailOpen ? "detail" : "list") : "split"}
  data-active={active || undefined}
  onpointerdown={() => nav.focus("issues")}
>
  {#if showList}
    <IssueList
      {tab}
      {issueRows}
      {copyRows}
      {cursor}
      {active}
      showBorder={!compact}
      {appFilter}
      {verifyGroups}
      {verifyExpanded}
      onToggleVerifyBucket={toggleVerifyBucket}
      {onRestartToUpdate}
      onListEl={(el: HTMLElement | undefined) => (listEl = el)}
      onSelectRow={() => (detailOpen = compact)}
      onOpen={openSelected}
    />
  {/if}
  {#if showDetail}
    <IssueDetail
      issue={selectedIssue}
      copyItem={selectedCopy}
      showBack={compact}
      onBack={() => (detailOpen = false)}
      {onSpawn}
      {onOpenThread}
      onSelectIssue={selectIssueById}
      onApprove={(i: Issue) => void approveIssueOrCopy(i, null)}
      onReject={(i: Issue) => openPrompt({ kind: "reject", issueId: i.id, title: i.title })}
      onPark={(i: Issue) => void parkIssue(i)}
      onBlock={(i: Issue) => openIssueBlockersPicker(i)}
      onEdit={(i: Issue) => openEditPrompt(i)}
      onNote={(i: Issue) => openPrompt({ kind: "note", issueId: i.id, title: i.title })}
      onApproveCopy={(c: CopyDecision) => void approveIssueOrCopy(null, c)}
      onCite={promptMode ? (att: Issue["attachments"][number]) => citeIntoPrompt?.(att) : undefined}
      {onRestartToUpdate}
    />
  {/if}
</div>
