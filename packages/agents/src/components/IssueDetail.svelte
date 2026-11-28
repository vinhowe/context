<script lang="ts">
  import AlertTriangle from "@lucide/svelte/icons/alert-triangle";
  import Check from "@lucide/svelte/icons/check";
  import Link2 from "@lucide/svelte/icons/link-2";
  import Play from "@lucide/svelte/icons/play";
  import RotateCcw from "@lucide/svelte/icons/rotate-ccw";

  import { Button } from "../lib/components/ui/button";
  import { Kbd } from "../lib/components/ui/kbd";
  import { issuesStore, type CopyDecision, type Issue, type IssueThreadRef } from "../lib/issues.svelte";
  import { cn } from "../lib/utils";

  const {
    issue,
    copyItem,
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
  }: {
    issue: Issue | null;
    copyItem: CopyDecision | null;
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
  } = $props();

  const problems = $derived(issue ? issuesStore.upstreamFor(issue.id) : []);
  const dependents = $derived(issue ? issuesStore.dependentsOf(issue.id) : []);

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

<div class="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-xs">
  {#if copyItem}
    <div class="mx-auto flex max-w-2xl flex-col gap-4">
      <div class="flex flex-wrap items-center gap-2">
        <span class={cn("rounded px-1.5 py-0.5 text-[0.6875rem] font-medium uppercase", statusTone(copyItem.status))}>
          {copyItem.status}
        </span>
        <span class="font-mono text-muted-foreground">{copyItem.copyId}</span>
        {#if copyItem.app}<span class="text-muted-foreground">{copyItem.app}</span>{/if}
        <span class="ml-auto text-muted-foreground">{copyItem.actor} {shortTime(copyItem.at)}</span>
      </div>
      {#if copyItem.template !== undefined}
        <div class="rounded-panel border bg-card p-3 text-sm text-foreground">{copyItem.template}</div>
      {/if}
      {#if copyItem.variants}
        <div class="rounded-panel border bg-card p-3">
          <div class="mb-2 text-[0.6875rem] font-medium text-muted-foreground uppercase">Variants</div>
          <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            {#each Object.entries(copyItem.variants) as [k, v] (k)}
              <dt class="font-mono text-muted-foreground">{k}</dt>
              <dd class="text-foreground">{v}</dd>
            {/each}
          </dl>
        </div>
      {/if}
      <div class="flex items-center gap-2">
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
    <div class="mx-auto flex max-w-2xl flex-col gap-4">
      <div class="flex flex-col gap-1.5">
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
        <h2 class="text-sm font-semibold text-foreground">{issue.title}</h2>
        {#if issue.claimedBy}
          <div class="text-muted-foreground">
            Claimed by <span class="text-foreground">{issue.claimedBy.actor}</span>
            {#if issue.claimedBy.branch}
              on <code class="font-mono text-foreground">{issue.claimedBy.branch}</code>{/if}
          </div>
        {/if}
      </div>

      {#if problems.length > 0}
        <div
          class="flex items-start gap-2 rounded-panel border border-amber-500/40 bg-amber-500/10 p-3 text-amber-700 dark:text-amber-300"
        >
          <AlertTriangle class="mt-0.5 size-3.5 shrink-0" />
          <div class="flex flex-col gap-1">
            <span class="font-medium">Upstream reopened</span>
            {#each problems as p (p.blockerId)}
              <button
                type="button"
                class="text-left underline-offset-2 hover:underline"
                onclick={() => onSelectIssue(p.blockerId)}
              >
                {p.blockerId} ({p.status}): {p.title}{p.reopenNote ? ` — ${p.reopenNote}` : ""}
              </button>
            {/each}
          </div>
        </div>
      {/if}

      {#if issue.reopenNote}
        <div class="rounded-panel border border-amber-500/30 bg-card px-3 py-2 text-amber-700 dark:text-amber-300">
          Reopened: {issue.reopenNote}
        </div>
      {/if}

      <div class="flex flex-wrap items-center gap-1.5">
        <Button variant="default" size="sm" tabindex={-1} onclick={() => onSpawn(issue)}>
          <Play /> Spawn <Kbd>s</Kbd>
        </Button>
        {#if issue.status === "verify" || issue.status === "open" || issue.status === "in_progress"}
          <Button variant="outline" size="sm" tabindex={-1} onclick={() => onApprove(issue)}>
            <Check /> Close <Kbd>a</Kbd>
          </Button>
        {/if}
        {#if issue.status === "verify" || issue.status === "closed"}
          <Button variant="outline" size="sm" tabindex={-1} onclick={() => onReject(issue)}>
            <RotateCcw /> Reject <Kbd>r</Kbd>
          </Button>
        {/if}
        <Button variant="ghost" size="sm" tabindex={-1} onclick={() => onPark(issue)}>
          {issue.status === "later" ? "Promote" : "Later"}
          <Kbd>p</Kbd>
        </Button>
        <Button variant="ghost" size="sm" tabindex={-1} onclick={() => onBlock(issue)}>Blockers <Kbd>b</Kbd></Button>
        <Button variant="ghost" size="sm" tabindex={-1} onclick={() => onEdit(issue)}>Edit <Kbd>e</Kbd></Button>
        <Button variant="ghost" size="sm" tabindex={-1} onclick={() => onNote(issue)}>Note <Kbd>c</Kbd></Button>
      </div>

      {#if issue.body}
        <div class="rounded-panel border bg-card p-3 whitespace-pre-wrap text-foreground">{issue.body}</div>
      {/if}

      {#if issue.context}
        <div class="rounded-panel border bg-card px-3 py-2 font-mono text-[0.6875rem] text-muted-foreground">
          {#if issue.context.svelteLoc}<div>loc: {issue.context.svelteLoc}</div>{/if}
          {#if issue.context.copyId}<div>copy: {issue.context.copyId}</div>{/if}
          {#if issue.context.selector}<div>selector: {issue.context.selector}</div>{/if}
          {#if issue.context.text}<div>text: {issue.context.text}</div>{/if}
          {#if issue.context.url}<div>url: {issue.context.url}</div>{/if}
          {#if Boolean(issue.context.device) || Boolean(issue.context.viewport)}
            <div>
              {issue.context.device ?? ""}{issue.context.viewport
                ? ` ${String(issue.context.viewport.w)}x${String(issue.context.viewport.h)}`
                : ""}
            </div>
          {/if}
        </div>
      {/if}

      {#if issue.attachments.length > 0}
        <section class="flex flex-col gap-2">
          <h3 class="text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase">
            Attachments ({issue.attachments.length})
          </h3>
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {#each issue.attachments as att (`${att.sha}.${att.ext}`)}
              <a
                href={issuesStore.assetUrl(att)}
                target="_blank"
                rel="noreferrer"
                class="overflow-hidden rounded-panel border bg-card transition hover:border-primary"
              >
                <img
                  src={issuesStore.assetUrl(att)}
                  alt={att.caption ?? `${att.sha.slice(0, 8)}.${att.ext}`}
                  class="max-h-56 w-full object-contain bg-muted/30"
                  loading="lazy"
                />
                {#if att.caption}
                  <div class="border-t px-2.5 py-1 text-[0.6875rem] text-muted-foreground">{att.caption}</div>
                {/if}
              </a>
            {/each}
          </div>
        </section>
      {/if}

      {#if (issue.threads?.length ?? 0) > 0}
        <section class="flex flex-col gap-1.5">
          <h3 class="text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase">
            Linked Threads (<Kbd>Enter</Kbd>)
          </h3>
          {#each issue.threads ?? [] as ref (`${ref.environmentId}/${ref.threadId}`)}
            <button
              type="button"
              class="flex items-center gap-2 rounded-control border bg-card px-2.5 py-1.5 text-left hover:bg-accent"
              onclick={() => onOpenThread(ref)}
            >
              <Link2 class="size-3.5 shrink-0 text-muted-foreground" />
              <span class="truncate font-mono text-foreground">{ref.threadId}</span>
              <span class="ml-auto text-muted-foreground">{ref.environmentId}</span>
            </button>
          {/each}
        </section>
      {/if}

      {#if issue.blockedBy.length > 0 || dependents.length > 0}
        <section class="flex flex-col gap-1.5">
          <h3 class="text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase">Dependencies</h3>
          {#each issue.blockedBy as blockerId (blockerId)}
            {@const blocker = issuesStore.byId.get(blockerId)}
            <button
              type="button"
              class="flex items-center gap-2 rounded-control border bg-card px-2.5 py-1.5 text-left hover:bg-accent"
              onclick={() => onSelectIssue(blockerId)}
            >
              <span class="text-muted-foreground">blocked by</span>
              <span class="font-mono text-foreground">{blockerId}</span>
              {#if blocker}
                <span class="truncate text-foreground">{blocker.title}</span>
                <span class="ml-auto text-muted-foreground">{blocker.status}</span>
              {/if}
            </button>
          {/each}
          {#each dependents as dep (dep.id)}
            <button
              type="button"
              class="flex items-center gap-2 rounded-control border bg-card px-2.5 py-1.5 text-left hover:bg-accent"
              onclick={() => onSelectIssue(dep.id)}
            >
              <span class="text-muted-foreground">blocks</span>
              <span class="font-mono text-foreground">{dep.id}</span>
              <span class="truncate text-foreground">{dep.title}</span>
              <span class="ml-auto text-muted-foreground">{dep.status}</span>
            </button>
          {/each}
        </section>
      {/if}

      {#if issue.notes.length > 0}
        <section class="flex flex-col gap-1.5">
          <h3 class="text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase">
            Notes ({issue.notes.length})
          </h3>
          {#each issue.notes as note, idx (idx)}
            <div class="rounded-control border bg-card px-3 py-2">
              <div class="mb-0.5 flex items-center gap-2 text-[0.6875rem] text-muted-foreground">
                <span class="font-medium text-foreground">{note.actor}</span>
                {#if note.commit}<code class="font-mono">{note.commit.slice(0, 7)}</code>{/if}
                <span class="ml-auto">{shortTime(note.at)}</span>
              </div>
              <p class="whitespace-pre-wrap text-foreground">{note.text}</p>
            </div>
          {/each}
        </section>
      {/if}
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
