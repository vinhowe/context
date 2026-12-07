<script lang="ts">
  import { onMount } from "svelte";

  import { nav } from "../keys/nav.svelte";
  import { reveal } from "../keys/reveal";
  import { copy, plain } from "../lib/copy";
  import { getIssuePromptDraft, setIssuePromptDraft, type IssuePromptDraft } from "../lib/drafts";
  import { countIssuesByApp, issueAppOf, stepIssueApp, type IssueAppId } from "../lib/issueApps";
  import {
    approveIssueOrCopy,
    confirmDismissIssue,
    isIssuesViewIdle,
    issuesNavIds,
    openIssueLinkedThread,
    parkIssue,
    submitIssuePrompt,
    triggerVerifyRestart,
    undoLastIssueAction,
  } from "../lib/issues-actions";
  import { startIssueUndoShortcut } from "../lib/issueUndo";
  import {
    editPromptModeFor,
    newPromptModeFor,
    stepIssueTab,
    tabForIssue,
    type IssuePromptMode,
    type IssuePromptSubmitPayload,
    type PromptImage,
  } from "../lib/issues-helpers";
  import { openIssueBlockersPicker, openIssueFilterPicker } from "../lib/issues-pickers";
  import { issuesStore, type CopyDecision, type Issue, type IssueTab, type IssueThreadRef } from "../lib/issues.svelte";
  import { layout, startEscapeListener } from "../lib/layout.svelte";
  import { route } from "../lib/route.svelte";
  import { cn, watch } from "@context/ui";
  import { groupVerifyIssues, verifyBucketFor, verifyBucketForNavId, visibleVerifyIssues } from "../lib/verify-groups";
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

  const compact = $derived(layout.issuesCompact);
  let detailOpen = $derived(compact ? false : false);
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
  const ids = $derived(issuesNavIds(tab, copyRows, visibleRows, { groups: verifyGroups, expanded: verifyExpanded }));
  const cursor = $derived(nav.cursor("issues"));
  const active = $derived(nav.isActive("issues"));
  const focusedVerifyBucket = $derived(verifyBucketForNavId(cursor));

  const selectedIssue = $derived<Issue | null>(
    tab === "copy" || focusedVerifyBucket !== null
      ? null
      : (visibleRows.find((i) => i.id === cursor) ?? visibleRows[0] ?? issueRows[0] ?? null),
  );
  const selectedCopy = $derived<CopyDecision | null>(
    tab === "copy" ? (copyRows.find((c) => `copy:${c.copyId}` === cursor) ?? copyRows[0] ?? null) : null,
  );

  function switchTab(next: IssueTab, focusId?: string): void {
    detailOpen = compact && Boolean(focusId);
    route.openIssues(next, focusId);
    if (focusId) nav.place("issues", focusId);
  }

  function stepApp(delta: number): void {
    if (tab === "copy") return;
    appFilter = stepIssueApp(appFilter, delta);
    detailOpen = false;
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
    if (focusedVerifyBucket) return toggleVerifyBucket(focusedVerifyBucket);
    if (compact && !detailOpen) {
      if (selectedIssue || selectedCopy) detailOpen = true;
      return;
    }
    openIssueLinkedThread(selectedIssue, onOpenThread);
  }

  function handleBackAction(): void {
    if (compact && detailOpen) detailOpen = false;
    else if (focusedVerifyBucket && verifyExpanded[focusedVerifyBucket]) toggleVerifyBucket(focusedVerifyBucket);
  }

  function openPrompt(mode: IssuePromptMode): void {
    restoredDraft = null;
    promptAutoFocus = true;
    promptMode = mode;
    promptFocusSeq += 1;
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
    openPrompt(newPromptModeFor(tab, appFilter, selectedIssue, defaultBlocked));
  }

  async function handlePromptSubmit(payload: IssuePromptSubmitPayload): Promise<void> {
    const mode = promptMode;
    if (!mode) return;
    if (!payload.keepOpen) closePrompt();
    await submitIssuePrompt(mode, payload, selectIssueById);
  }

  let placedInitial: string | null = null;
  $effect(() => {
    if (!initialIssueId || initialIssueId === placedInitial || !issuesStore.byId.has(initialIssueId)) return;
    placedInitial = initialIssueId;
    selectIssueById(initialIssueId);
  });

  $effect(() => {
    if (initialIssueId && placedInitial !== initialIssueId) return;
    if (selectedIssue?.id) route.rememberIssue(selectedIssue.id);
  });

  const canHandleShortcut = (): boolean => isIssuesViewIdle(promptMode !== null);

  function runUndo(): void {
    void undoLastIssueAction(selectIssueById, (copyId) => {
      switchTab("copy");
      nav.point("issues", `copy:${copyId}`);
    });
  }

  watch(
    () => compact && detailOpen,
    (listening) => (listening ? startEscapeListener(canHandleShortcut, () => (detailOpen = false)) : undefined),
  );
  $effect(() => startIssueUndoShortcut(canHandleShortcut, runUndo));

  const openIssuePrompt = (kind: "reject" | "note", target: Issue | null): void => {
    if (target) openPrompt({ kind, issueId: target.id, title: target.title });
  };

  onMount(() =>
    nav.register("issues", {
      ids: () => ids,
      reveal: (id) => listEl && reveal(listEl, id),
      actions: {
        openIssue: handleOpenAction,
        toggleSection: () => focusedVerifyBucket && toggleVerifyBucket(focusedVerifyBucket),
        restartBuild: () => triggerVerifyRestart(verifyGroups, appFilter, onRestartToUpdate),
        backToList: handleBackAction,
        spawnIssue: () => selectedIssue && onSpawn(selectedIssue),
        approveIssue: () => void approveIssueOrCopy(selectedIssue, selectedCopy),
        rejectIssue: () => openIssuePrompt("reject", selectedIssue),
        parkIssue: () => void parkIssue(selectedIssue),
        blockIssue: () => openIssueBlockersPicker(selectedIssue),
        newIssue: () => openNewPrompt(false),
        newBlockedIssue: () => openNewPrompt(true),
        editIssue: () => selectedIssue && openPrompt(editPromptModeFor(selectedIssue)),
        noteIssue: () => openIssuePrompt("note", selectedIssue),
        filterIssues: () =>
          openIssueFilterPicker({
            onTab: switchTab,
            onIssue: selectIssueById,
            onApp: (next) => (appFilter = next),
            currentApp: appFilter,
            tabRows,
          }),
        tabNext: () => switchTab(stepIssueTab(tab, 1)),
        tabPrev: () => switchTab(stepIssueTab(tab, -1)),
        appNext: () => stepApp(1),
        appPrev: () => stepApp(-1),
        dismissIssue: () => confirmDismissIssue(selectedIssue),
        undoIssue: runUndo,
      },
    }),
  );
</script>

<div class="issues-surface flex min-h-0 min-w-0 flex-1 flex-col" data-issues-surface>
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
    aria-label={plain(copy("agents.issues.panel_label"))}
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
        onOpen={(i: Issue) => openIssueLinkedThread(i, onOpenThread)}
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
        onReject={(i: Issue) => openIssuePrompt("reject", i)}
        onPark={(i: Issue) => void parkIssue(i)}
        onBlock={(i: Issue) => openIssueBlockersPicker(i)}
        onEdit={(i: Issue) => openPrompt(editPromptModeFor(i))}
        onNote={(i: Issue) => openIssuePrompt("note", i)}
        onApproveCopy={(c: CopyDecision) => void approveIssueOrCopy(null, c)}
        onCite={promptMode ? (att: Issue["attachments"][number]) => citeIntoPrompt?.(att) : undefined}
        {onRestartToUpdate}
      />
    {/if}
  </div>
</div>
