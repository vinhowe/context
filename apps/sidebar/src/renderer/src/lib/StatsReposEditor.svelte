<script lang="ts">
  // Compact inline editor for adding/removing git repositories (local or over SSH) to track SLOC.
  import { Icon } from "@context/ui";
  import { Copy } from "@context/dev-review";
  import { isValidHost, isValidRepoPath, repoTargetId } from "$shared/stats";
  import { copyPlain } from "./copy";
  import { statsStore } from "./stats.svelte";
  import { focusRoot } from "./ui.svelte";

  let hostDraft = $state("");
  let pathDraft = $state("~/dev/");

  const canAdd = $derived(isValidHost(hostDraft) && isValidRepoPath(pathDraft));

  function submitRepo(): void {
    if (!canAdd) return;
    void statsStore.addRepo(hostDraft, pathDraft);
    hostDraft = "";
    pathDraft = "~/dev/";
  }

  function closeEditor(): void {
    statsStore.editingTarget = null;
    focusRoot();
  }

  function onInputKeydown(e: KeyboardEvent): void {
    e.stopPropagation();
    if (e.key === "Enter") submitRepo();
    else if (e.key === "Escape") closeEditor();
  }
</script>

<div class="mt-1 flex flex-col gap-1.5 rounded-lg bg-(--color-pod-hover) px-2 py-1.5 text-3xs">
  <div class="flex items-center justify-between gap-1">
    <div class="flex items-center gap-1">
      <button
        type="button"
        class="cursor-pointer rounded-sm px-1 py-0.5 text-muted-foreground transition-colors hover:text-foreground"
        onclick={() => {
          statsStore.editingTarget = "default";
        }}
      >
        <Copy id="sidebar.stats.tab_warn" />
      </button>
      <button
        type="button"
        class="cursor-pointer rounded-sm px-1 py-0.5 text-muted-foreground transition-colors hover:text-foreground"
        onclick={() => {
          statsStore.editingTarget = "hosts";
        }}
      >
        <Copy id="sidebar.stats.tab_hosts" />
      </button>
      <span class="rounded-sm bg-accent px-1 py-0.5 font-medium text-foreground">
        <Copy id="sidebar.stats.tab_repos" />
      </span>
    </div>
    <button
      type="button"
      aria-label={copyPlain("sidebar.stats.close_title")}
      class="inline-flex size-4 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
      onclick={closeEditor}
    >
      <Icon name="x" class="size-2.5" />
    </button>
  </div>

  {#if statsStore.config.repos.length > 0}
    <div class="flex flex-wrap gap-1">
      {#each statsStore.config.repos as repo (repoTargetId(repo.host, repo.path))}
        <span
          class="inline-flex items-center gap-1 rounded-sm border border-pod-border bg-background/75 px-1.5 py-0.5 text-foreground/85"
        >
          <span>{repo.host}:{repo.path}</span>
          <button
            type="button"
            aria-label={copyPlain("sidebar.stats.remove_repo_title")}
            class="cursor-pointer text-muted-foreground hover:text-destructive"
            onclick={() => void statsStore.removeRepo(repo.host, repo.path)}
          >
            <Icon name="x" class="size-2.5" />
          </button>
        </span>
      {/each}
    </div>
  {/if}

  <div class="flex items-center gap-1">
    <input
      type="text"
      list="sidebar-stats-repo-hosts"
      bind:value={hostDraft}
      onkeydown={onInputKeydown}
      placeholder={copyPlain("sidebar.stats.host_placeholder")}
      aria-label={copyPlain("sidebar.stats.host_placeholder")}
      class="h-5 w-20 min-w-0 rounded-sm border border-pod-border bg-background/80 px-1.5 text-3xs text-foreground outline-none focus:border-ring"
    />
    <datalist id="sidebar-stats-repo-hosts">
      <option value="local"></option>
      {#each statsStore.availableHosts as host (host)}
        <option value={host}></option>
      {/each}
    </datalist>
    <input
      type="text"
      bind:value={pathDraft}
      onkeydown={onInputKeydown}
      placeholder={copyPlain("sidebar.stats.repo_placeholder")}
      aria-label={copyPlain("sidebar.stats.repo_placeholder")}
      class="h-5 min-w-0 flex-1 rounded-sm border border-pod-border bg-background/80 px-1.5 text-3xs text-foreground outline-none focus:border-ring"
    />
    <button
      type="button"
      disabled={!canAdd}
      aria-label={copyPlain("sidebar.stats.add_repo_title")}
      class="inline-flex size-5 shrink-0 items-center justify-center rounded-sm border border-pod-border transition-colors {canAdd
        ? 'cursor-pointer bg-accent text-foreground hover:bg-accent/80'
        : 'text-muted-foreground/40'}"
      onclick={submitRepo}
    >
      <Icon name="plus" class="size-3" />
    </button>
  </div>
</div>
