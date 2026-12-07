<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
  import { Copy } from "@context/dev-review";

  import { nav } from "../keys/nav.svelte";
  import { shortTime } from "../lib/issues-helpers";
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
  const hasVerifyBadge = $derived(
    Boolean(verifyStatus) &&
      (Boolean(verifyStatus?.targets && verifyStatus.targets.length > 1) || verifyStatus?.state !== "unknown"),
  );
  const hasAttribution = $derived(
    Boolean(latestVerification) || Boolean(issue.verifiedCommit) || verifications.length > 1,
  );
  const showVerifyCard = $derived(
    Boolean(
      latestVerification && (issue.status === "verify" || Boolean(issue.verifiedCommit) || verifications.length > 1),
    ) ||
      (issue.status === "verify" && hasVerifyBadge),
  );
  const filedContext = $derived(issue.context);
  const filedDeviceViewport = $derived(
    filedContext
      ? [
          filedContext.device,
          filedContext.viewport ? `${String(filedContext.viewport.w)}x${String(filedContext.viewport.h)}` : null,
        ]
          .filter(Boolean)
          .join(" ")
      : "",
  );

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

{#snippet verifyAttribution()}
  {#if latestVerification}
    <span class="min-w-0 leading-5 wrap-break-word">
      <Copy id="agents.issues.verified_by" /> <span class="font-mono text-foreground">{latestVerification.actor}</span>
    </span>
  {/if}
  {#if issue.verifiedCommit}
    <Tooltip label={`Copy verified commit SHA: ${issue.verifiedCommit}`} side="top">
      <button
        type="button"
        tabindex={-1}
        class="inline-flex h-5 shrink-0 items-center gap-1 rounded-control border bg-muted/50 px-1.5 font-mono text-3xs leading-none text-foreground transition hover:bg-muted"
        onclick={() => copyValue(issue.verifiedCommit ?? "", "verified commit SHA")}
      >
        <Icon name="git-commit" class="size-3 shrink-0 text-muted-foreground" />
        <span>{issue.verifiedCommit.slice(0, 7)}</span>
      </button>
    </Tooltip>
  {/if}
  {#if verifications.length > 1}
    <span
      class="inline-flex h-5 shrink-0 items-center rounded-control border border-transparent bg-muted px-1.5 text-3xs leading-none"
    >
      <Copy id="agents.issues.verify_round" params={{ count: verifications.length }} />
    </span>
  {/if}
{/snippet}

{#if showVerifyCard}
  <div
    class="flex min-w-0 flex-col gap-1.5 rounded-panel border bg-card px-3 py-2 text-2xs text-muted-foreground"
    data-verify-card
  >
    {#if hasVerifyBadge}
      <div class="flex min-h-5 items-start justify-between gap-x-3" data-verify-header>
        <div class="flex min-h-5 min-w-0 flex-wrap items-center gap-1.5">
          <IssueVerifyBadge status={verifyStatus} {onRestartToUpdate} />
        </div>
        {#if latestVerification}
          <span class="shrink-0 leading-5 whitespace-nowrap tabular-nums" data-verify-time>
            {shortTime(latestVerification.at)}
          </span>
        {/if}
      </div>
      {#if hasAttribution}
        <div class="flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1" data-verify-meta>
          {@render verifyAttribution()}
        </div>
      {/if}
    {:else}
      <div class="flex min-h-5 items-start justify-between gap-x-3" data-verify-header>
        <div class="flex min-h-5 min-w-0 flex-wrap items-center gap-x-2 gap-y-1" data-verify-meta>
          {@render verifyAttribution()}
        </div>
        {#if latestVerification}
          <span class="shrink-0 leading-5 whitespace-nowrap tabular-nums" data-verify-time>
            {shortTime(latestVerification.at)}
          </span>
        {/if}
      </div>
    {/if}
    {#if latestVerification?.proof}
      <div class="min-w-0 leading-4 wrap-break-word text-foreground/80" data-verify-proof>
        <span class="text-muted-foreground"><Copy id="agents.issues.verify_proof" /></span>
        {latestVerification.proof}
      </div>
    {/if}
    {#if verifications.length > 1}
      <div class="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-1.5 text-3xs" data-verify-earlier>
        <span class="shrink-0 leading-4"><Copy id="agents.issues.earlier_attempts" /></span>
        {#each verifications.slice(0, -1) as prev, idx (idx)}
          <span class="inline-flex h-4.5 items-center gap-1 rounded-sm bg-muted/50 px-1.5 font-mono leading-none">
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
    class="flex min-w-0 flex-col gap-1 rounded-panel border bg-card px-3 py-2 font-mono text-2xs break-all text-muted-foreground"
    data-filed-context
  >
    {#if Boolean(filedContext.commit) || Boolean(filedContext.branch)}
      <div class="flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1 font-sans text-2xs">
        {#if filedContext.commit}
          <Tooltip label={`Filed on commit ${filedContext.commit} (click to copy)`} side="top">
            <button
              type="button"
              tabindex={-1}
              class="inline-flex h-5 shrink-0 items-center gap-1 rounded-control border bg-muted/40 px-1.5 font-mono text-3xs leading-none whitespace-nowrap text-foreground transition hover:bg-muted"
              onclick={() => copyValue(filedContext.commit ?? "", "filed commit SHA")}
            >
              <Icon name="git-commit" class="size-3 shrink-0 text-muted-foreground" />
              <Copy id="agents.issues.filed_on" params={{ sha: filedContext.commit.slice(0, 7) }} />
            </button>
          </Tooltip>
        {/if}
        {#if filedContext.branch}
          <span class="inline-flex min-w-0 items-center gap-1 break-all text-muted-foreground">
            <Icon name="git-branch" class="size-3 shrink-0" />
            <span class="font-mono">{filedContext.branch}</span>
          </span>
        {/if}
      </div>
    {/if}
    {#if filedContext.svelteLoc}<div>
        <Copy id="agents.issues.ctx_loc" params={{ value: filedContext.svelteLoc }} />
      </div>{/if}
    {#if filedContext.copyId}<div>
        <Copy id="agents.issues.ctx_copy" params={{ value: filedContext.copyId }} />
      </div>{/if}
    {#if filedContext.selector}<div>
        <Copy id="agents.issues.ctx_selector" params={{ value: filedContext.selector }} />
      </div>{/if}
    {#if filedContext.text}<div><Copy id="agents.issues.ctx_text" params={{ value: filedContext.text }} /></div>{/if}
    {#if filedContext.url}<div><Copy id="agents.issues.ctx_url" params={{ value: filedContext.url }} /></div>{/if}
    {#if filedDeviceViewport}<div>{filedDeviceViewport}</div>{/if}
  </div>
{/if}
