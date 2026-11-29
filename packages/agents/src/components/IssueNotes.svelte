<script lang="ts">
  import Bot from "@lucide/svelte/icons/bot";
  import FileText from "@lucide/svelte/icons/file-text";
  import GitCommitHorizontal from "@lucide/svelte/icons/git-commit-horizontal";

  import { nav } from "../keys/nav.svelte";
  import type { Issue } from "../lib/issues.svelte";
  import Markdown from "./Markdown.svelte";

  const {
    notes,
  }: {
    notes: Issue["notes"];
  } = $props();

  function shortTime(iso: string): string {
    return iso.slice(0, 16).replace("T", " ");
  }

  function isAgentActor(actor: string): boolean {
    return /^(?:antigravity|claude|codex|t3)(?::|$)/.test(actor);
  }

  function copyProvenance(value: string, label: string): void {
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

{#if notes.length > 0}
  <section class="flex flex-col gap-1.5">
    <h3 class="text-[0.6875rem] font-medium tracking-wider text-muted-foreground uppercase">
      Notes ({notes.length})
    </h3>
    {#each notes as note, idx (idx)}
      {@const agent = isAgentActor(note.actor)}
      <div class="min-w-0 rounded-control border bg-card px-3 py-2">
        <div class="mb-1 flex min-h-5 items-start justify-between gap-x-3 text-[0.6875rem] text-muted-foreground">
          <div class="flex min-h-5 min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
            {#if agent}
              <span
                class="inline-flex h-5 max-w-full items-center gap-1 rounded-control border bg-muted/60 px-1.5 font-mono text-[0.625rem] leading-none font-medium text-foreground"
                title={note.session ? `Session ${note.session}` : note.actor}
              >
                <Bot class="size-2.5 shrink-0 text-muted-foreground" />
                <span class="truncate">{note.actor}</span>
              </span>
            {:else}
              <span class="leading-5 font-medium text-foreground">{note.actor}</span>
            {/if}
            {#if note.commit}
              <button
                type="button"
                tabindex={-1}
                class="inline-flex h-5 shrink-0 items-center gap-1 rounded-control border border-transparent px-1 font-mono text-[0.625rem] leading-none text-muted-foreground transition hover:border-border hover:bg-muted/60 hover:text-foreground"
                title={`Copy commit SHA: ${note.commit}`}
                onclick={() => copyProvenance(note.commit ?? "", "commit SHA")}
              >
                <GitCommitHorizontal class="size-2.5 shrink-0" />
                <span>{note.commit.slice(0, 7)}</span>
              </button>
            {/if}
            {#if note.transcript}
              <button
                type="button"
                tabindex={-1}
                class="inline-flex h-5 shrink-0 items-center gap-1 rounded-control border border-transparent px-1 text-[0.625rem] leading-none text-muted-foreground transition hover:border-border hover:bg-muted/60 hover:text-foreground"
                title={`Copy transcript path: ${note.transcript}`}
                onclick={() => copyProvenance(note.transcript ?? "", "transcript path")}
              >
                <FileText class="size-2.5 shrink-0" />
                <span>transcript</span>
              </button>
            {:else if note.session}
              <button
                type="button"
                tabindex={-1}
                class="inline-flex h-5 shrink-0 items-center gap-1 rounded-control border border-transparent px-1 font-mono text-[0.625rem] leading-none text-muted-foreground transition hover:border-border hover:bg-muted/60 hover:text-foreground"
                title={`Copy session ID: ${note.session}`}
                onclick={() => copyProvenance(note.session ?? "", "session id")}
              >
                <span>session</span>
              </button>
            {/if}
          </div>
          <span class="shrink-0 leading-5 whitespace-nowrap tabular-nums">{shortTime(note.at)}</span>
        </div>
        <Markdown source={note.text} class="min-w-0 text-xs wrap-break-word" />
      </div>
    {/each}
  </section>
{/if}
