<script lang="ts">
  import AlertTriangle from "@lucide/svelte/icons/alert-triangle";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Check from "@lucide/svelte/icons/check";
  import FileText from "@lucide/svelte/icons/file-text";
  import Link2 from "@lucide/svelte/icons/link-2";

  import { nav } from "../keys/nav.svelte";
  import { Button } from "../lib/components/ui/button";
  import { Kbd } from "../lib/components/ui/kbd";
  import { copy } from "../lib/copy";
  import { issuesStore, type CopyDecision, type Issue, type IssueThreadRef } from "../lib/issues.svelte";
  import { cn } from "../lib/utils";
  import ImageLightbox, { type LightboxItem } from "./ImageLightbox.svelte";
  import IssueActions from "./IssueActions.svelte";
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
    onRestartToUpdate?: (() => void) | undefined;
  } = $props();

  const problems = $derived(issue ? issuesStore.upstreamFor(issue.id) : []);
  const dependents = $derived(issue ? issuesStore.dependentsOf(issue.id) : []);
  const verifyStatus = $derived(issue?.status === "verify" ? issuesStore.verifyStatusFor(issue.id) : null);
  const lightboxItems = $derived<LightboxItem[]>(
    (issue?.attachments ?? []).map((att) => ({
      src: issuesStore.assetUrl(att),
      label: `${att.sha.slice(0, 8)}.${att.ext}`,
      caption: att.caption,
    })),
  );
  let lightboxIndex = $state<number | null>(null);

  $effect(() => {
    if (issue?.id !== undefined || issue === null) lightboxIndex = null;
  });

  function shortTime(iso: string): string {
    return iso.slice(0, 16).replace("T", " ");
  }

  function statusTone(status: string): string {
    if (status === "verify") return "bg-amber-500/15 text-amber-600 dark:text-amber-400";
    if (status === "in_progress") return "bg-sky-500/15 text-sky-600 dark:text-sky-400";
    if (status === "closed" || status === "approved") return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400";
    return "bg-muted text-muted-foreground";
  }
</script>

<div class="flex min-h-0 min-w-0 flex-1 flex-col">
  {#if showBack && onBack}
    <div class="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/20 px-3 py-1.5">
      <button
        type="button"
        tabindex={-1}
        data-action="issues-back"
        onclick={onBack}
        class="inline-flex items-center gap-1.5 rounded-control px-1.5 py-0.5 text-xs font-medium text-muted-foreground transition hover:bg-accent hover:text-foreground"
      >
        <ArrowLeft class="size-3.5 shrink-0" />
        <span><Text text={copy("agents.issues.back_to_list")} /></span>
        <Kbd>Esc</Kbd>
      </button>
    </div>
  {/if}
  <div class="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-3 text-xs sm:px-5 sm:py-4">
    {#if copyItem}
      <div class="mx-auto flex min-w-0 max-w-2xl flex-col gap-4">
        <div class="flex flex-wrap items-center gap-2">
          <span class={cn("rounded px-1.5 py-0.5 text-[0.6875rem] font-medium uppercase", statusTone(copyItem.status))}>
            {copyItem.status}
          </span>
          <span class="font-mono break-all text-muted-foreground">{copyItem.copyId}</span>
          {#if copyItem.app}<span class="text-muted-foreground">{copyItem.app}</span>{/if}
          <span class="ml-auto text-muted-foreground">{copyItem.actor} {shortTime(copyItem.at)}</span>
        </div>
        {#if copyItem.template !== undefined}
          <div class="rounded-panel border bg-card p-3 text-sm wrap-break-word text-foreground">
            {copyItem.template}
          </div>
        {/if}
        {#if copyItem.variants}
          <div class="rounded-panel border bg-card p-3">
            <div class="mb-2 text-[0.6875rem] font-medium text-muted-foreground uppercase">Variants</div>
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
              <Check /> Approve <Kbd>a</Kbd>
            </Button>
          {/if}
          <span class="text-muted-foreground">
            Run <code class="font-mono">pnpm issue apply-copy</code> to write to catalog.toml
          </span>
        </div>
      </div>
    {:else if issue}
      <div class="mx-auto flex min-w-0 max-w-2xl flex-col gap-4">
        <div class="flex min-w-0 flex-col gap-1.5">
          <div class="flex flex-wrap items-center gap-2">
            <span class={cn("rounded px-1.5 py-0.5 text-[0.6875rem] font-medium uppercase", statusTone(issue.status))}>
              {issue.status.replace("_", " ")}
            </span>
            <span class="font-mono text-muted-foreground">{issue.id}</span>
            {#if issue.app}<span class="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">{issue.app}</span>{/if}
            {#each issue.tags as tag (tag)}
              <span class="rounded border px-1.5 py-0.5 text-muted-foreground">{tag}</span>
            {/each}
            <span class="ml-auto text-muted-foreground">{issue.createdBy} {shortTime(issue.updatedAt)}</span>
          </div>
          <h2 class="text-sm font-semibold wrap-break-word text-foreground">{issue.title}</h2>
          {#if issue.claimedBy}
            <div class="flex flex-wrap items-center gap-1.5 text-muted-foreground">
              <span class="wrap-break-word">
                Claimed by <span class="font-mono text-foreground">{issue.claimedBy.actor}</span>
                {#if issue.claimedBy.branch}
                  on <code class="font-mono break-all text-foreground">{issue.claimedBy.branch}</code>{/if}
              </span>
              {#if issue.claimedBy.transcript}
                <button
                  type="button"
                  tabindex={-1}
                  class="inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[0.625rem] text-muted-foreground hover:bg-muted hover:text-foreground"
                  title={`Copy transcript path: ${issue.claimedBy.transcript}`}
                  onclick={() => {
                    void navigator.clipboard.writeText(issue.claimedBy?.transcript ?? "").then(() => {
                      nav.message = "Copied transcript path";
                    });
                  }}
                >
                  <FileText class="size-2.5" />
                  <span>transcript</span>
                </button>
              {/if}
            </div>
          {/if}
        </div>

        {#if problems.length > 0}
          <div
            class="flex items-start gap-2 rounded-panel border border-amber-500/40 bg-amber-500/10 p-3 text-amber-700 dark:text-amber-300"
          >
            <AlertTriangle class="mt-0.5 size-3.5 shrink-0" />
            <div class="flex min-w-0 flex-col gap-1">
              <span class="font-medium">Upstream reopened</span>
              {#each problems as p (p.blockerId)}
                <button
                  type="button"
                  class="text-left wrap-break-word underline-offset-2 hover:underline"
                  onclick={() => onSelectIssue(p.blockerId)}
                >
                  {p.blockerId} ({p.status}): {p.title}{p.reopenNote ? ` — ${p.reopenNote}` : ""}
                </button>
              {/each}
            </div>
          </div>
        {/if}

        {#if issue.reopenNote}
          <div
            class="rounded-panel border border-amber-500/30 bg-card px-3 py-2 wrap-break-word text-amber-700 dark:text-amber-300"
          >
            Reopened: {issue.reopenNote}
          </div>
        {/if}

        <IssueActions {issue} {onSpawn} {onApprove} {onReject} {onPark} {onBlock} {onEdit} {onNote} />

        {#if issue.body}
          <Markdown source={issue.body} class="min-w-0 rounded-panel border bg-card p-3 text-xs wrap-break-word" />
        {/if}

        <IssueProvenance {issue} {verifyStatus} {onRestartToUpdate} />

        {#if issue.attachments.length > 0}
          <section class="flex flex-col gap-2">
            <h3 class="text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase">
              Attachments ({issue.attachments.length})
            </h3>
            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {#each issue.attachments as att, idx (`${att.sha}.${att.ext}`)}
                <button
                  type="button"
                  tabindex={-1}
                  class="cursor-zoom-in overflow-hidden rounded-panel border bg-card text-left transition hover:border-primary"
                  onclick={() => (lightboxIndex = idx)}
                >
                  <img
                    src={issuesStore.assetUrl(att)}
                    alt={att.caption ?? `${att.sha.slice(0, 8)}.${att.ext}`}
                    class="max-h-56 w-full bg-muted/30 object-contain"
                    loading="lazy"
                  />
                  {#if att.caption}
                    <div class="border-t px-2.5 py-1 text-[0.6875rem] text-muted-foreground">{att.caption}</div>
                  {/if}
                </button>
              {/each}
            </div>
          </section>
        {/if}

        {#if (issue.threads?.length ?? 0) > 0}
          <section class="flex min-w-0 flex-col gap-1.5">
            <h3 class="text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase">
              Linked Threads (<Kbd>Enter</Kbd>)
            </h3>
            {#each issue.threads ?? [] as ref (`${ref.environmentId}/${ref.threadId}`)}
              <button
                type="button"
                class="flex w-full min-w-0 items-center gap-2 rounded-control border bg-card px-2.5 py-1.5 text-left hover:bg-accent"
                onclick={() => onOpenThread(ref)}
              >
                <Link2 class="size-3.5 shrink-0 text-muted-foreground" />
                <span class="truncate font-mono text-foreground">{ref.threadId}</span>
                <span class="ml-auto shrink-0 text-muted-foreground">{ref.environmentId}</span>
              </button>
            {/each}
          </section>
        {/if}

        {#if issue.blockedBy.length > 0 || dependents.length > 0}
          <section class="flex min-w-0 flex-col gap-1.5">
            <h3 class="text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase">Dependencies</h3>
            {#each issue.blockedBy as blockerId (blockerId)}
              {@const blocker = issuesStore.byId.get(blockerId)}
              <button
                type="button"
                class="flex w-full min-w-0 items-center gap-2 rounded-control border bg-card px-2.5 py-1.5 text-left hover:bg-accent"
                onclick={() => onSelectIssue(blockerId)}
              >
                <span class="shrink-0 text-muted-foreground">blocked by</span>
                <span class="shrink-0 font-mono text-foreground">{blockerId}</span>
                {#if blocker}
                  <span class="truncate text-foreground">{blocker.title}</span>
                  <span class="ml-auto shrink-0 text-muted-foreground">{blocker.status}</span>
                {/if}
              </button>
            {/each}
            {#each dependents as dep (dep.id)}
              <button
                type="button"
                class="flex w-full min-w-0 items-center gap-2 rounded-control border bg-card px-2.5 py-1.5 text-left hover:bg-accent"
                onclick={() => onSelectIssue(dep.id)}
              >
                <span class="shrink-0 text-muted-foreground">blocks</span>
                <span class="shrink-0 font-mono text-foreground">{dep.id}</span>
                <span class="truncate text-foreground">{dep.title}</span>
                <span class="ml-auto shrink-0 text-muted-foreground">{dep.status}</span>
              </button>
            {/each}
          </section>
        {/if}

        <IssueNotes notes={issue.notes} />
      </div>
    {:else}
      <div class="grid h-full place-items-center px-6 text-muted-foreground">
        <p class="flex flex-wrap items-center justify-center gap-1.5">
          <span>Press</span>
          <Kbd>n</Kbd> <span>to create an issue, or switch tabs with</span>
          <Kbd>[</Kbd>
          <Kbd>]</Kbd>
        </p>
      </div>
    {/if}
  </div>
</div>

{#if lightboxIndex !== null && lightboxItems.length > 0}
  <ImageLightbox
    items={lightboxItems}
    index={lightboxIndex}
    onSelect={(next: number) => (lightboxIndex = next)}
    onClose={() => (lightboxIndex = null)}
  />
{/if}
