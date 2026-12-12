<script lang="ts">
  import type { IssueAttachment } from "@context/issues/core";
  import { Badge, Button, Icon, Kbd, Tooltip, cn } from "@context/ui";

  import { nav } from "../keys/nav.svelte";
  import { copy } from "../lib/copy";
  import { issueStatusLabel, issueStatusTone, shortTime } from "../lib/issues-helpers";
  import { issuesStore, type CopyDecision, type Issue, type IssueThreadRef } from "../lib/issues.svelte";
  import IssueAttachments from "./IssueAttachments.svelte";
  import IssueNotes from "./IssueNotes.svelte";
  import IssueProvenance from "./IssueProvenance.svelte";
  import Markdown from "./Markdown.svelte";
  import Text from "./Text.svelte";

  const {
    issue,
    copyItem,
    showBack = false,
    onBack,
    onSpawn,
    onOpenThread,
    onSelectIssue,
    onApprove,
    onReject,
    onPark,
    onBlock,
    onEdit,
    onNote,
    onApproveCopy,
    onCite,
    onRestartToUpdate,
  }: {
    issue: Issue | null;
    copyItem: CopyDecision | null;
    showBack?: boolean | undefined;
    onBack?: (() => void) | undefined;
    onSpawn: (issue: Issue) => void;
    onOpenThread: (ref: IssueThreadRef) => void;
    onSelectIssue: (id: string) => void;
    onApprove: (issue: Issue) => void;
    onReject: (issue: Issue) => void;
    onPark: (issue: Issue) => void;
    onBlock: (issue: Issue) => void;
    onEdit: (issue: Issue) => void;
    onNote: (issue: Issue) => void;
    onApproveCopy: (decision: CopyDecision) => void;
    onCite?: ((att: IssueAttachment) => void) | undefined;
    onRestartToUpdate?: (() => void) | undefined;
  } = $props();

  const problems = $derived(issue ? issuesStore.upstreamFor(issue.id) : []);
  const dependents = $derived(issue ? issuesStore.dependentsOf(issue.id) : []);
  const verifyStatus = $derived(issue?.status === "verify" ? issuesStore.verifyStatusFor(issue.id) : null);

  let scrollEl: HTMLElement | undefined = $state();
  const activeItemKey = $derived(copyItem ? `copy:${copyItem.copyId}` : issue ? `issue:${issue.id}` : null);
  let lastItemKey: string | null = null;
  $effect(() => {
    if (activeItemKey === lastItemKey) return;
    lastItemKey = activeItemKey;
    if (scrollEl) scrollEl.scrollTop = 0;
  });

  const metaBadge = "px-1.5 text-2xs leading-none";
  const ghostBtn = "px-1.5 text-muted-foreground hover:text-foreground";
</script>

<div class="flex min-h-0 min-w-0 flex-1 flex-col">
  {#if showBack && onBack}
    <div class="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/20 px-(--issues-px) py-1.5">
      <button
        type="button"
        tabindex={-1}
        data-action="issues-back"
        onclick={onBack}
        class="-ml-1.5 inline-flex items-center gap-1.5 rounded-control px-1.5 py-0.5 text-xs font-medium text-muted-foreground transition hover:bg-accent hover:text-foreground"
      >
        <Icon name="arrow-left" class="size-3.5 shrink-0" />
        <span><Text text={copy("agents.issues.back_to_list")} /></span>
        <Kbd>Esc</Kbd>
      </button>
    </div>
  {/if}
  <div
    bind:this={scrollEl}
    class="min-h-0 min-w-0 flex-1 overflow-y-auto px-(--issues-detail-px) py-3 text-xs @[47.5rem]:py-4"
  >
    {#if copyItem}
      <div class="flex min-w-0 flex-col gap-4 @[47.5rem]:max-w-3xl">
        <div class="flex min-h-5 items-start justify-between gap-x-3 gap-y-1" data-issue-meta>
          <div class="flex min-h-5 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Badge variant="secondary" class={cn(metaBadge, "uppercase", issueStatusTone(copyItem.status))}>
              {copyItem.status}
            </Badge>
            <span class="font-mono leading-5 break-all text-muted-foreground">{copyItem.copyId}</span>
            {#if copyItem.app}
              <Badge variant="muted" class={metaBadge}>{copyItem.app}</Badge>
            {/if}
          </div>
          <span class="shrink-0 leading-5 whitespace-nowrap text-muted-foreground tabular-nums">
            {copyItem.actor}
            {shortTime(copyItem.at)}
          </span>
        </div>
        {#if copyItem.template !== undefined}
          <div class="rounded-panel border bg-card p-3 text-sm wrap-break-word text-foreground">
            {copyItem.template}
          </div>
        {/if}
        {#if copyItem.variants}
          <div class="rounded-panel border bg-card p-3">
            <div class="mb-2 text-2xs font-medium text-muted-foreground uppercase">
              <Text text={copy("agents.issues.copy_variants")} />
            </div>
            <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              {#each Object.entries(copyItem.variants) as [k, v] (k)}
                <dt class="font-mono text-muted-foreground">{k}</dt>
                <dd class="wrap-break-word text-foreground">{v}</dd>
              {/each}
            </dl>
          </div>
        {/if}
        <div class="flex flex-wrap items-center gap-2">
          {#if copyItem.status !== "approved"}
            <Button variant="default" size="sm" tabindex={-1} onclick={() => onApproveCopy(copyItem)}>
              <Icon name="check" />
              <Text text={copy("agents.issues.copy_approve")} />
              <Kbd>a</Kbd>
            </Button>
          {/if}
          <span class="text-muted-foreground">
            <Text text={copy("agents.issues.copy_apply_prefix")} />
            <code class="font-mono">pnpm issue apply-copy</code>
            <Text text={copy("agents.issues.copy_apply_suffix")} />
          </span>
        </div>
      </div>
    {:else if issue}
      <div class="flex min-w-0 flex-col gap-4 @[47.5rem]:max-w-3xl">
        <div class="flex min-w-0 flex-col gap-1.5">
          <div class="flex min-h-5 items-start justify-between gap-x-3 gap-y-1" data-issue-meta>
            <div class="flex min-h-5 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <Badge variant="secondary" class={cn(metaBadge, "uppercase", issueStatusTone(issue.status))}>
                {issueStatusLabel(issue.status)}
              </Badge>
              <span class="font-mono leading-5 text-muted-foreground">{issue.id}</span>
              {#if issue.app}
                <Badge variant="muted" class={metaBadge}>{issue.app}</Badge>
              {/if}
              {#each issue.tags as tag (tag)}
                <Badge variant="outline" class={cn(metaBadge, "bg-transparent font-normal text-muted-foreground")}>
                  {tag}
                </Badge>
              {/each}
            </div>
            <span class="shrink-0 leading-5 whitespace-nowrap text-muted-foreground tabular-nums">
              {issue.createdBy}
              {shortTime(issue.updatedAt)}
            </span>
          </div>
          <h2 class="text-sm font-semibold wrap-break-word text-foreground">{issue.title}</h2>
          {#if issue.claimedBy}
            <div class="flex flex-wrap items-center gap-1.5 text-muted-foreground">
              <span class="wrap-break-word">
                <Text text={copy("agents.issues.claimed_by")} />
                <span class="font-mono text-foreground">{issue.claimedBy.actor}</span>
                {#if issue.claimedBy.branch}
                  <Text text={copy("agents.issues.claimed_on")} />
                  <code class="font-mono break-all text-foreground">{issue.claimedBy.branch}</code>
                {/if}
              </span>
              {#if issue.claimedBy.transcript}
                <Tooltip label={`Copy transcript path: ${issue.claimedBy.transcript}`} side="top">
                  <button
                    type="button"
                    tabindex={-1}
                    class="inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-3xs text-muted-foreground hover:bg-muted hover:text-foreground"
                    onclick={() => {
                      void navigator.clipboard.writeText(issue.claimedBy?.transcript ?? "").then(() => {
                        nav.message = "Copied transcript path";
                      });
                    }}
                  >
                    <Icon name="file-text" class="size-2.5" />
                    <Text text={copy("agents.issues.transcript")} />
                  </button>
                </Tooltip>
              {/if}
            </div>
          {/if}
        </div>

        {#if problems.length > 0}
          <div class="flex items-start gap-2 rounded-panel border border-warning/40 bg-warning/10 p-3 text-warning">
            <Icon name="alert-triangle" class="mt-0.5 size-3.5 shrink-0" />
            <div class="flex min-w-0 flex-col gap-1">
              <span class="font-medium"><Text text={copy("agents.issues.upstream_reopened")} /></span>
              {#each problems as p (p.blockerId)}
                <button
                  type="button"
                  tabindex={-1}
                  class="text-left wrap-break-word underline-offset-2 hover:underline"
                  onclick={() => onSelectIssue(p.blockerId)}
                >
                  {p.blockerId} ({issueStatusLabel(p.status)}): {p.title}{p.reopenNote ? `. ${p.reopenNote}` : ""}
                </button>
              {/each}
            </div>
          </div>
        {/if}

        {#if issue.reopenNote}
          <div class="rounded-panel border border-warning/30 bg-card px-3 py-2 text-warning">
            <div class="mb-0.5 text-2xs font-medium uppercase"><Text text={copy("agents.issues.reopened")} /></div>
            <Markdown source={issue.reopenNote} class="min-w-0 text-xs wrap-break-word text-warning" />
          </div>
        {/if}

        <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-y border-border/60 py-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <Button variant="default" size="sm" tabindex={-1} onclick={() => onSpawn(issue)}>
              <Icon name="play" />
              <Text text={copy("agents.issues.action_spawn")} />
              <Kbd>s</Kbd>
            </Button>
            {#if issue.status === "verify" || issue.status === "open" || issue.status === "in_progress"}
              <Button variant="outline" size="sm" tabindex={-1} onclick={() => onApprove(issue)}>
                <Icon name="check" />
                <Text text={copy("agents.issues.action_close")} />
                <Kbd>a</Kbd>
              </Button>
            {/if}
            {#if issue.status === "verify" || issue.status === "closed"}
              <Button variant="outline" size="sm" tabindex={-1} onclick={() => onReject(issue)}>
                <Icon name="rotate-ccw" />
                <Text text={copy("agents.issues.action_reject")} />
                <Kbd>r</Kbd>
              </Button>
            {/if}
          </div>
          <div class="flex flex-wrap items-center gap-0.5">
            <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onPark(issue)}>
              <Icon name={issue.status === "later" ? "arrow-up-right" : "clock"} />
              <Text
                text={copy(issue.status === "later" ? "agents.issues.action_promote" : "agents.issues.action_later")}
              />
              <Kbd>p</Kbd>
            </Button>
            <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onBlock(issue)}>
              <Icon name="link" />
              <Text text={copy("agents.issues.action_blockers")} />
              <Kbd>b</Kbd>
            </Button>
            <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onEdit(issue)}>
              <Icon name="pencil" />
              <Text text={copy("agents.issues.action_edit")} />
              <Kbd>e</Kbd>
            </Button>
            <Button variant="ghost" size="sm" class={ghostBtn} tabindex={-1} onclick={() => onNote(issue)}>
              <Icon name="message-square" />
              <Text text={copy("agents.issues.action_note")} />
              <Kbd>c</Kbd>
            </Button>
          </div>
        </div>

        {#if issue.body}
          <Markdown source={issue.body} class="min-w-0 rounded-panel border bg-card p-3 text-xs wrap-break-word" />
        {/if}

        <IssueProvenance {issue} {verifyStatus} {onRestartToUpdate} />
        <IssueAttachments issueId={issue.id} attachments={issue.attachments} {onCite} />

        {#if (issue.threads?.length ?? 0) > 0}
          <section class="flex min-w-0 flex-col gap-1.5">
            <h3 class="text-2xs font-medium tracking-wider text-muted-foreground uppercase">
              <Text text={copy("agents.issues.linked_threads")} /> (<Kbd>Enter</Kbd>)
            </h3>
            {#each issue.threads ?? [] as ref (`${ref.environmentId}/${ref.threadId}`)}
              <button
                type="button"
                tabindex={-1}
                class="flex w-full min-w-0 items-center gap-2 rounded-control border bg-card px-2.5 py-1.5 text-left hover:bg-accent"
                onclick={() => onOpenThread(ref)}
              >
                <Icon name="link" class="size-3.5 shrink-0 text-muted-foreground" />
                <span class="truncate font-mono text-foreground">{ref.threadId}</span>
                <span class="ml-auto shrink-0 text-muted-foreground">{ref.environmentId}</span>
              </button>
            {/each}
          </section>
        {/if}

        {#if issue.blockedBy.length > 0 || dependents.length > 0}
          <section class="flex min-w-0 flex-col gap-1.5">
            <h3 class="text-2xs font-medium tracking-wider text-muted-foreground uppercase">
              <Text text={copy("agents.issues.dependencies")} />
            </h3>
            {#each issue.blockedBy as blockerId (blockerId)}
              {@const blocker = issuesStore.byId.get(blockerId)}
              <button
                type="button"
                tabindex={-1}
                class="flex w-full min-w-0 items-center gap-2 rounded-control border bg-card px-2.5 py-1.5 text-left hover:bg-accent"
                onclick={() => onSelectIssue(blockerId)}
              >
                <span class="shrink-0 text-muted-foreground"><Text text={copy("agents.issues.blocked_by")} /></span>
                <span class="shrink-0 font-mono text-foreground">{blockerId}</span>
                {#if blocker}
                  <span class="truncate text-foreground">{blocker.title}</span>
                  <span class="ml-auto shrink-0 text-muted-foreground">{issueStatusLabel(blocker.status)}</span>
                {/if}
              </button>
            {/each}
            {#each dependents as dep (dep.id)}
              <button
                type="button"
                tabindex={-1}
                class="flex w-full min-w-0 items-center gap-2 rounded-control border bg-card px-2.5 py-1.5 text-left hover:bg-accent"
                onclick={() => onSelectIssue(dep.id)}
              >
                <span class="shrink-0 text-muted-foreground"><Text text={copy("agents.issues.blocks")} /></span>
                <span class="shrink-0 font-mono text-foreground">{dep.id}</span>
                <span class="truncate text-foreground">{dep.title}</span>
                <span class="ml-auto shrink-0 text-muted-foreground">{issueStatusLabel(dep.status)}</span>
              </button>
            {/each}
          </section>
        {/if}

        <IssueNotes notes={issue.notes} />
      </div>
    {:else}
      <div class="grid h-full place-items-center text-center text-muted-foreground">
        <p class="flex flex-wrap items-center justify-center gap-1.5">
          <Text text={copy("agents.issues.empty_press")} />
          <Kbd>n</Kbd>
          <Text text={copy("agents.issues.empty_hint")} />
          <Kbd>[</Kbd>
          <Kbd>]</Kbd>
        </p>
      </div>
    {/if}
  </div>
</div>
