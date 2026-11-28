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
      <div class="rounded-control border bg-card px-3 py-2">
        <div class="mb-1 flex flex-wrap items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
          {#if agent}
            <span
              class="inline-flex items-center gap-1 rounded-sm border bg-muted/60 px-1.5 py-0.5 font-mono text-[0.625rem] font-medium text-foreground"
              title={note.session ? `Session ${note.session}` : note.actor}
            >
              <Bot class="size-2.5 text-muted-foreground" />
              {note.actor}
            </span>
          {:else}
            <span class="font-medium text-foreground">{note.actor}</span>
          {/if}
          {#if note.commit}
            <button
              type="button"
              tabindex={-1}
              class="inline-flex items-center gap-1 rounded-sm border border-transparent px-1 py-0.5 font-mono text-[0.625rem] text-muted-foreground transition hover:border-border hover:bg-muted/60 hover:text-foreground"
              title={`Copy commit SHA: ${note.commit}`}
              onclick={() => copyProvenance(note.commit ?? "", "commit SHA")}
            >
              <GitCommitHorizontal class="size-2.5" />
              <span>{note.commit.slice(0, 7)}</span>
            </button>
          {/if}
          {#if note.transcript}
            <button
              type="button"
              tabindex={-1}
              class="inline-flex items-center gap-1 rounded-sm border border-transparent px-1 py-0.5 text-[0.625rem] text-muted-foreground transition hover:border-border hover:bg-muted/60 hover:text-foreground"
              title={`Copy transcript path: ${note.transcript}`}
              onclick={() => copyProvenance(note.transcript ?? "", "transcript path")}
            >
              <FileText class="size-2.5" />
              <span>transcript</span>
            </button>
          {:else if note.session}
            <button
              type="button"
              tabindex={-1}
              class="inline-flex items-center gap-1 rounded-sm border border-transparent px-1 py-0.5 font-mono text-[0.625rem] text-muted-foreground transition hover:border-border hover:bg-muted/60 hover:text-foreground"
              title={`Copy session ID: ${note.session}`}
              onclick={() => copyProvenance(note.session ?? "", "session id")}
            >
              <span>session</span>
            </button>
          {/if}
          <span class="ml-auto">{shortTime(note.at)}</span>
        </div>
        <Markdown source={note.text} class="min-w-0 text-xs wrap-break-word" />
      </div>
    {/each}
  </section>
{/if}
