<script lang="ts">
  import GitBranch from "@lucide/svelte/icons/git-branch";
  import GitCommitHorizontal from "@lucide/svelte/icons/git-commit-horizontal";

  import { nav } from "../keys/nav.svelte";
  import type { Issue, VerifyBuildStatus } from "../lib/issues.svelte";
  import IssueVerifyBadge from "./IssueVerifyBadge.svelte";

  const {
    issue,
    verifyStatus = null,
    onRestartToUpdate,
  }: {
    issue: Issue;
    verifyStatus?: VerifyBuildStatus | null | undefined;
    onRestartToUpdate?: (() => void) | undefined;
  } = $props();

  const verifications = $derived(issue.verifications ?? []);
  const latestVerification = $derived(verifications.at(-1) ?? null);
  const showVerifyCard = $derived(
    Boolean(
      latestVerification && (issue.status === "verify" || Boolean(issue.verifiedCommit) || verifications.length > 1),
    ) ||
      (issue.status === "verify" && Boolean(verifyStatus) && verifyStatus?.state !== "unknown"),
  );
  const filedContext = $derived(issue.context);

  function shortTime(iso: string): string {
    return iso.slice(0, 16).replace("T", " ");
  }

  function copyValue(value: string, label: string): void {
    void navigator.clipboard.writeText(value).then(
      () => {
        nav.message = `Copied ${label}`;
      },
      () => {
        nav.message = value;
      },
    );
  }
</script>

{#if showVerifyCard}
  <div class="flex flex-col gap-1.5 rounded-panel border bg-card px-3 py-2 text-[0.6875rem] text-muted-foreground">
    <div class="flex min-h-5 flex-wrap items-center gap-2">
      <IssueVerifyBadge status={verifyStatus} {onRestartToUpdate} />
      {#if latestVerification}
        <span>Verified by <span class="font-mono text-foreground">{latestVerification.actor}</span></span>
      {/if}
      {#if issue.verifiedCommit}
        <button
          type="button"
          tabindex={-1}
          class="inline-flex h-5 items-center gap-1 rounded-control border bg-muted/50 px-1.5 font-mono text-[0.625rem] leading-none text-foreground transition hover:bg-muted"
          title={`Copy verified commit SHA: ${issue.verifiedCommit}`}
          onclick={() => copyValue(issue.verifiedCommit ?? "", "verified commit SHA")}
        >
          <GitCommitHorizontal class="size-3 text-muted-foreground" />
          <span>{issue.verifiedCommit.slice(0, 7)}</span>
        </button>
      {/if}
      {#if verifications.length > 1}
        <span
          class="inline-flex h-5 items-center rounded-control border border-transparent bg-muted px-1.5 text-[0.625rem] leading-none"
        >
          round {verifications.length}
        </span>
      {/if}
      {#if latestVerification}
        <span class="ml-auto">{shortTime(latestVerification.at)}</span>
      {/if}
    </div>
    {#if verifications.length > 1}
      <div class="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-1.5 text-[0.625rem]">
        <span>Earlier attempts:</span>
        {#each verifications.slice(0, -1) as prev, idx (idx)}
          <span class="inline-flex items-center gap-1 rounded-sm bg-muted/50 px-1.5 py-0.5 font-mono">
            <span>#{idx + 1}</span>
            {#if prev.commit}<span>{prev.commit.slice(0, 7)}</span>{/if}
          </span>
        {/each}
      </div>
    {/if}
  </div>
{/if}

{#if filedContext}
  <div
    class="min-w-0 rounded-panel border bg-card px-3 py-2 font-mono text-[0.6875rem] break-all text-muted-foreground"
  >
    {#if Boolean(filedContext.commit) || Boolean(filedContext.branch)}
      <div class="mb-1 flex flex-wrap items-center gap-2 font-sans text-[0.6875rem]">
        {#if filedContext.commit}
          <button
            type="button"
            tabindex={-1}
            class="inline-flex items-center gap-1 rounded-sm border bg-muted/40 px-1.5 py-0.5 font-mono text-[0.625rem] text-foreground transition hover:bg-muted"
            title={`Filed on commit ${filedContext.commit} (click to copy)`}
            onclick={() => copyValue(filedContext.commit ?? "", "filed commit SHA")}
          >
            <GitCommitHorizontal class="size-3 text-muted-foreground" />
            <span>filed on {filedContext.commit.slice(0, 7)}</span>
          </button>
        {/if}
        {#if filedContext.branch}
          <span class="inline-flex items-center gap-1 text-muted-foreground">
            <GitBranch class="size-3" />
            <span class="font-mono">{filedContext.branch}</span>
          </span>
        {/if}
      </div>
    {/if}
    {#if filedContext.svelteLoc}<div>loc: {filedContext.svelteLoc}</div>{/if}
    {#if filedContext.copyId}<div>copy: {filedContext.copyId}</div>{/if}
    {#if filedContext.selector}<div>selector: {filedContext.selector}</div>{/if}
    {#if filedContext.text}<div>text: {filedContext.text}</div>{/if}
    {#if filedContext.url}<div>url: {filedContext.url}</div>{/if}
    {#if Boolean(filedContext.device) || Boolean(filedContext.viewport)}
      <div>
        {filedContext.device ?? ""}{filedContext.viewport
          ? ` ${String(filedContext.viewport.w)}x${String(filedContext.viewport.h)}`
          : ""}
      </div>
    {/if}
  </div>
{/if}
