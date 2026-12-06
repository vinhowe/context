<script lang="ts">
  // Compact inline opt-in editor for monitored SSH remotes and mountpoints.
  // Hosts from `~/.ssh/config` are listed locally without connecting until opted in.
  import { Icon } from "@context/ui";
  import { Copy } from "@context/dev-review";
  import { diskTargetId, isValidHost, isValidMount } from "$shared/stats";
  import { copyPlain } from "./copy";
  import { statsStore } from "./stats.svelte";
  import { focusRoot } from "./ui.svelte";

  let hostDraft = $state("");
  let mountDraft = $state("/");

  const canAdd = $derived(isValidHost(hostDraft) && isValidMount(mountDraft));
  const activeHosts = $derived(new Set(statsStore.config.targets.map((t) => t.host)));
  const activeMemoryHosts = $derived(new Set(statsStore.config.memoryHosts));
  const localName = $derived(statsStore.disks.find((d) => d.local)?.label ?? "local");
  const memoryHostChoices = $derived(["local", ...statsStore.availableHosts]);

  function submitTarget(): void {
    if (!canAdd) return;
    void statsStore.addTarget(hostDraft, mountDraft);
    hostDraft = "";
    mountDraft = "/";
  }

  function closeEditor(): void {
    statsStore.editingTarget = null;
    focusRoot();
  }

  function onInputKeydown(e: KeyboardEvent): void {
    e.stopPropagation();
    if (e.key === "Enter") submitTarget();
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
      <span class="rounded-sm bg-accent px-1 py-0.5 font-medium text-foreground">
        <Copy id="sidebar.stats.tab_hosts" />
      </span>
      <button
        type="button"
        class="cursor-pointer rounded-sm px-1 py-0.5 text-muted-foreground transition-colors hover:text-foreground"
        onclick={() => {
          statsStore.editingTarget = "repos";
        }}
      >
        <Copy id="sidebar.stats.tab_repos" />
      </button>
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

  {#if statsStore.availableHosts.length > 0}
    <div class="scroll-quiet flex max-h-16 flex-wrap gap-1 overflow-y-auto">
      {#each statsStore.availableHosts as host (host)}
        {@const enabled = activeHosts.has(host)}
        <button
          type="button"
          class="cursor-pointer rounded-sm border px-1.5 py-0.5 transition-colors {enabled
            ? 'border-pod-border bg-accent font-medium text-foreground'
            : 'border-transparent text-muted-foreground/70 hover:bg-background/60 hover:text-foreground'}"
          onclick={() => void statsStore.toggleHost(host)}
        >
          {host}
        </button>
      {/each}
    </div>
  {/if}

  {#if statsStore.config.targets.length > 0}
    <div class="flex flex-wrap gap-1">
      {#each statsStore.config.targets as target (diskTargetId(target.host, target.mount))}
        <span
          class="inline-flex items-center gap-1 rounded-sm border border-pod-border bg-background/75 px-1.5 py-0.5 text-foreground/85"
        >
          <span>{target.host}:{target.mount}</span>
          <button
            type="button"
            aria-label={copyPlain("sidebar.stats.remove_mount_title")}
            class="cursor-pointer text-muted-foreground hover:text-destructive"
            onclick={() => void statsStore.removeTarget(target.host, target.mount)}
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
      list="sidebar-stats-hosts"
      bind:value={hostDraft}
      onkeydown={onInputKeydown}
      placeholder={copyPlain("sidebar.stats.host_placeholder")}
      aria-label={copyPlain("sidebar.stats.host_placeholder")}
      class="h-5 w-20 min-w-0 rounded-sm border border-pod-border bg-background/80 px-1.5 text-3xs text-foreground outline-none focus:border-ring"
    />
    <datalist id="sidebar-stats-hosts">
      <option value="local"></option>
      {#each statsStore.availableHosts as host (host)}
        <option value={host}></option>
      {/each}
    </datalist>
    <input
      type="text"
      bind:value={mountDraft}
      onkeydown={onInputKeydown}
      placeholder={copyPlain("sidebar.stats.mount_placeholder")}
      aria-label={copyPlain("sidebar.stats.mount_placeholder")}
      class="h-5 min-w-0 flex-1 rounded-sm border border-pod-border bg-background/80 px-1.5 text-3xs text-foreground outline-none focus:border-ring"
    />
    <button
      type="button"
      disabled={!canAdd}
      aria-label={copyPlain("sidebar.stats.add_mount_title")}
      class="inline-flex size-5 shrink-0 items-center justify-center rounded-sm border border-pod-border transition-colors {canAdd
        ? 'cursor-pointer bg-accent text-foreground hover:bg-accent/80'
        : 'text-muted-foreground/40'}"
      onclick={submitTarget}
    >
      <Icon name="plus" class="size-3" />
    </button>
  </div>

  <div class="flex flex-col gap-1 border-t border-pod-border/50 pt-1">
    <span class="inline-flex items-center gap-1 text-muted-foreground">
      <Icon name="memory" class="size-2.5 shrink-0 opacity-75" />
      <Copy id="sidebar.stats.memory_label" />
    </span>
    <div class="scroll-quiet flex max-h-14 flex-wrap gap-1 overflow-y-auto">
      {#each memoryHostChoices as host (host)}
        {@const enabled = activeMemoryHosts.has(host)}
        <button
          type="button"
          class="cursor-pointer rounded-sm border px-1.5 py-0.5 transition-colors {enabled
            ? 'border-pod-border bg-accent font-medium text-foreground'
            : 'border-transparent text-muted-foreground/70 hover:bg-background/60 hover:text-foreground'}"
          onclick={() => void statsStore.toggleMemoryHost(host)}
        >
          {host === "local" ? localName : host}
        </button>
      {/each}
    </div>
  </div>
</div>
