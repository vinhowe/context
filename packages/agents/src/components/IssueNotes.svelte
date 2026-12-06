<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";

  import { nav } from "../keys/nav.svelte";
  import { copy } from "../lib/copy";
  import { shortTime } from "../lib/issues-helpers";
  import type { Issue } from "../lib/issues.svelte";
  import Markdown from "./Markdown.svelte";
  import Text from "./Text.svelte";

  const {
    notes,
  }: {
    notes: Issue["notes"];
  } = $props();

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
    <h3 class="text-2xs font-medium tracking-wider text-muted-foreground uppercase">
      <Text text={copy("agents.issues.notes_heading", { count: notes.length })} />
    </h3>
    {#each notes as note, idx (idx)}
      {@const agent = isAgentActor(note.actor)}
      <div class="min-w-0 rounded-control border bg-card px-3 py-2">
        <div class="mb-1 flex min-h-5 items-start justify-between gap-x-3 text-2xs text-muted-foreground">
          <div class="flex min-h-5 min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
            {#if agent}
              <Tooltip label={note.session ? `Session ${note.session}` : note.actor} side="top">
                <span
                  class="inline-flex h-5 max-w-full items-center gap-1 rounded-control border bg-muted/60 px-1.5 font-mono text-3xs leading-none font-medium text-foreground"
                >
                  <Icon name="bot" class="size-2.5 shrink-0 text-muted-foreground" />
                  <span class="truncate">{note.actor}</span>
                </span>
              </Tooltip>
            {:else}
              <span class="leading-5 font-medium text-foreground">{note.actor}</span>
            {/if}
            {#if note.commit}
              <Tooltip label={`Copy commit SHA: ${note.commit}`} side="top">
                <button
                  type="button"
                  tabindex={-1}
                  class="inline-flex h-5 shrink-0 items-center gap-1 rounded-control border border-transparent px-1 font-mono text-3xs leading-none text-muted-foreground transition hover:border-border hover:bg-muted/60 hover:text-foreground"
                  onclick={() => copyProvenance(note.commit ?? "", "commit SHA")}
                >
                  <Icon name="git-commit" class="size-2.5 shrink-0" />
                  <span>{note.commit.slice(0, 7)}</span>
                </button>
              </Tooltip>
            {/if}
            {#if note.transcript}
              <Tooltip label={`Copy transcript path: ${note.transcript}`} side="top">
                <button
                  type="button"
                  tabindex={-1}
                  class="inline-flex h-5 shrink-0 items-center gap-1 rounded-control border border-transparent px-1 text-3xs leading-none text-muted-foreground transition hover:border-border hover:bg-muted/60 hover:text-foreground"
                  onclick={() => copyProvenance(note.transcript ?? "", "transcript path")}
                >
                  <Icon name="file-text" class="size-2.5 shrink-0" />
                  <Text text={copy("agents.issues.transcript")} />
                </button>
              </Tooltip>
            {:else if note.session}
              <Tooltip label={`Copy session ID: ${note.session}`} side="top">
                <button
                  type="button"
                  tabindex={-1}
                  class="inline-flex h-5 shrink-0 items-center gap-1 rounded-control border border-transparent px-1 font-mono text-3xs leading-none text-muted-foreground transition hover:border-border hover:bg-muted/60 hover:text-foreground"
                  onclick={() => copyProvenance(note.session ?? "", "session id")}
                >
                  <Text text={copy("agents.issues.session")} />
                </button>
              </Tooltip>
            {/if}
          </div>
          <span class="shrink-0 leading-5 whitespace-nowrap tabular-nums">{shortTime(note.at)}</span>
        </div>
        <Markdown source={note.text} class="min-w-0 text-xs wrap-break-word" />
      </div>
    {/each}
  </section>
{/if}
