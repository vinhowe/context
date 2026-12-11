<script lang="ts">
  // Compact inline editor for StatsDashboard: warning thresholds, monitored SSH hosts/mounts, and SLOC repos.
  import { Copy } from "@context/dev-review";
  import { Icon } from "@context/ui";
  import {
    DEFAULT_APP_WARN_GB,
    diskTargetId,
    isValidHost,
    isValidMount,
    isValidRepoPath,
    repoTargetId,
    ruleForMachine,
    type WarnRule,
    type WarnUnit,
  } from "$shared/stats";
  import { copyPlain } from "./copy";
  import { statsStore } from "./stats.svelte";
  import { focusRoot } from "./ui.svelte";

  const mode = $derived<"hosts" | "repos" | "warn">(
    statsStore.editingTarget === "hosts" ? "hosts" : statsStore.editingTarget === "repos" ? "repos" : "warn",
  );

  // Warn tab state
  const warnTarget = $derived(mode === "warn" ? (statsStore.editingTarget ?? "default") : "default");
  const isDefaultWarn = $derived(warnTarget === "default");
  const targetIsMemory = $derived(warnTarget.startsWith("mem:"));
  const targetMachine = $derived(
    isDefaultWarn
      ? null
      : (statsStore.disks.find((d) => d.id === warnTarget) ??
          statsStore.memories.find((m) => m.id === warnTarget) ??
          null),
  );
  const hasOverride = $derived(!isDefaultWarn && Boolean(statsStore.config.overrides[warnTarget]));
  const activeRule = $derived<WarnRule>(
    isDefaultWarn ? statsStore.config.defaultWarn : ruleForMachine(statsStore.config, warnTarget),
  );

  // Hosts & Repos draft state
  let mountHost = $state("");
  let mountPath = $state("/");
  let repoHost = $state("");
  let repoPath = $state("~/dev/");

  const canAddMount = $derived(isValidHost(mountHost) && isValidMount(mountPath));
  const canAddRepo = $derived(isValidHost(repoHost) && isValidRepoPath(repoPath));
  const activeHosts = $derived(new Set(statsStore.config.targets.map((t) => t.host)));
  const activeMemoryHosts = $derived(new Set(statsStore.config.memoryHosts));
  const localName = $derived(statsStore.disks.find((d) => d.local)?.label ?? "local");
  const memoryHostChoices = $derived(["local", ...statsStore.availableHosts]);

  function closeEditor(): void {
    statsStore.editingTarget = null;
    focusRoot();
  }

  function commitWarn(nextUnit: WarnUnit, rawText: string): void {
    const parsed = Number(rawText);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    const rule: WarnRule = { unit: nextUnit, value: parsed };
    if (isDefaultWarn) void statsStore.setDefaultRule(rule);
    else void statsStore.setMachineOverride(warnTarget, rule);
  }

  function submitMount(): void {
    if (!canAddMount) return;
    void statsStore.addTarget(mountHost, mountPath);
    mountHost = "";
    mountPath = "/";
  }

  function submitRepo(): void {
    if (!canAddRepo) return;
    void statsStore.addRepo(repoHost, repoPath);
    repoHost = "";
    repoPath = "~/dev/";
  }

  function onTextKeydown(e: KeyboardEvent, onEnter: () => void): void {
    e.stopPropagation();
    if (e.key === "Enter") onEnter();
    else if (e.key === "Escape") closeEditor();
  }
</script>

{#snippet tabButton(labelId: string, active: boolean, target: string)}
  <button
    type="button"
    class="cursor-pointer rounded-sm px-1 py-0.5 transition-colors {active
      ? 'bg-accent font-medium text-foreground'
      : 'text-muted-foreground hover:text-foreground'}"
    onclick={() => {
      statsStore.editingTarget = target;
    }}
  >
    <Copy id={labelId} />
  </button>
{/snippet}

{#snippet removableChips(items: readonly { key: string; label: string; onRemove: () => void }[], removeAriaId: string)}
  {#if items.length > 0}
    <div class="flex flex-wrap gap-1">
      {#each items as item (item.key)}
        <span
          class="inline-flex items-center gap-1 rounded-sm border border-pod-border bg-background/75 px-1.5 py-0.5 text-foreground/85"
        >
          <span>{item.label}</span>
          <button
            type="button"
            aria-label={copyPlain(removeAriaId)}
            class="cursor-pointer text-muted-foreground hover:text-destructive"
            onclick={item.onRemove}
          >
            <Icon name="x" class="size-2.5" />
          </button>
        </span>
      {/each}
    </div>
  {/if}
{/snippet}

<div class="mt-1 flex flex-col gap-1.5 rounded-lg bg-(--color-pod-hover) px-2 py-1.5 text-3xs">
  <div class="flex items-center justify-between gap-1">
    <div class="flex min-w-0 items-center gap-1">
      {@render tabButton(
        mode === "warn" ? "sidebar.stats.warn_default" : "sidebar.stats.tab_warn",
        mode === "warn" && isDefaultWarn,
        "default",
      )}
      {#if mode === "warn" && targetMachine}
        <span
          class="inline-flex min-w-0 items-center gap-1 rounded-sm bg-accent px-1 py-0.5 font-medium text-foreground"
        >
          <Icon name={targetIsMemory ? "memory" : "hard-drive"} class="size-2.5 shrink-0 opacity-75" />
          <span class="truncate">{targetMachine.label}</span>
        </span>
      {/if}
      {#if mode === "warn" && hasOverride}
        <button
          type="button"
          class="cursor-pointer text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          onclick={() => void statsStore.setMachineOverride(warnTarget, null)}
        >
          <Copy id="sidebar.stats.warn_reset" />
        </button>
      {/if}
      {@render tabButton("sidebar.stats.tab_hosts", mode === "hosts", "hosts")}
      {@render tabButton("sidebar.stats.tab_repos", mode === "repos", "repos")}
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

  {#if mode === "warn"}
    <div class="flex items-center gap-1.5">
      <div class="inline-flex rounded-sm border border-pod-border bg-background/80 p-0.5">
        {#each [["pct", "sidebar.stats.warn_unit_pct"], ["gb", "sidebar.stats.warn_unit_gb"]] as const as [unit, copyId] (unit)}
          <button
            type="button"
            class="cursor-pointer rounded-sm px-1.5 py-0.5 transition-colors {activeRule.unit === unit
              ? 'bg-accent font-medium text-foreground'
              : 'text-muted-foreground hover:text-foreground'}"
            onclick={() => commitWarn(unit, String(unit === "pct" ? 85 : 25))}
          >
            <Copy id={copyId} />
          </button>
        {/each}
      </div>
      <span class="text-muted-foreground">{activeRule.unit === "pct" ? ">=" : "<="}</span>
      <input
        type="number"
        min="1"
        max={activeRule.unit === "pct" ? 99 : 100000}
        step={activeRule.unit === "pct" ? 1 : 5}
        value={activeRule.value}
        oninput={(e) => commitWarn(activeRule.unit, e.currentTarget.value)}
        onkeydown={(e) =>
          onTextKeydown(e, () => {
            commitWarn(activeRule.unit, e.currentTarget.value);
            closeEditor();
          })}
        aria-label={activeRule.unit === "pct" ? "Warning percent threshold" : "Warning GB left threshold"}
        class="h-5 w-12 rounded-sm border border-pod-border bg-background/80 px-1 text-right text-3xs font-medium text-foreground tabular-nums outline-none focus:border-ring"
      />
      <span class="text-muted-foreground">{activeRule.unit === "pct" ? "%" : "GB"}</span>
    </div>
    {#if isDefaultWarn}
      <div class="flex items-center gap-1.5 border-t border-pod-border/50 pt-1">
        <Icon name="context" class="size-2.5 shrink-0 text-muted-foreground" />
        <span class="text-muted-foreground"><Copy id="sidebar.stats.app_warn_label" /></span>
        <span class="text-muted-foreground">>=</span>
        <input
          type="number"
          min="0.5"
          max="64"
          step="0.5"
          value={statsStore.config.appWarnGb ?? DEFAULT_APP_WARN_GB}
          oninput={(e) => {
            const v = Number(e.currentTarget.value);
            if (Number.isFinite(v) && v >= 0.5) void statsStore.setAppWarnGb(v);
          }}
          onkeydown={(e) =>
            onTextKeydown(e, () => {
              const v = Number(e.currentTarget.value);
              if (Number.isFinite(v) && v >= 0.5) void statsStore.setAppWarnGb(v);
              closeEditor();
            })}
          aria-label={copyPlain("sidebar.stats.app_warn_aria")}
          class="h-5 w-12 rounded-sm border border-pod-border bg-background/80 px-1 text-right text-3xs font-medium text-foreground tabular-nums outline-none focus:border-ring"
        />
        <span class="text-muted-foreground"><Copy id="sidebar.stats.unit_gb" /></span>
      </div>
    {/if}
  {:else}
    <datalist id="sidebar-stats-hosts-list">
      <option value="local"></option>
      {#each statsStore.availableHosts as host (host)}
        <option value={host}></option>
      {/each}
    </datalist>

    {#if mode === "hosts"}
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

      {@render removableChips(
        statsStore.config.targets.map((t) => ({
          key: diskTargetId(t.host, t.mount),
          label: `${t.host}:${t.mount}`,
          onRemove: () => void statsStore.removeTarget(t.host, t.mount),
        })),
        "sidebar.stats.remove_mount_title",
      )}

      <div class="flex items-center gap-1">
        <input
          type="text"
          list="sidebar-stats-hosts-list"
          bind:value={mountHost}
          onkeydown={(e) => onTextKeydown(e, submitMount)}
          placeholder={copyPlain("sidebar.stats.host_placeholder")}
          aria-label={copyPlain("sidebar.stats.host_placeholder")}
          class="h-5 w-20 min-w-0 rounded-sm border border-pod-border bg-background/80 px-1.5 text-3xs text-foreground outline-none focus:border-ring"
        />
        <input
          type="text"
          bind:value={mountPath}
          onkeydown={(e) => onTextKeydown(e, submitMount)}
          placeholder={copyPlain("sidebar.stats.mount_placeholder")}
          aria-label={copyPlain("sidebar.stats.mount_placeholder")}
          class="h-5 min-w-0 flex-1 rounded-sm border border-pod-border bg-background/80 px-1.5 text-3xs text-foreground outline-none focus:border-ring"
        />
        <button
          type="button"
          disabled={!canAddMount}
          aria-label={copyPlain("sidebar.stats.add_mount_title")}
          class="inline-flex size-5 shrink-0 items-center justify-center rounded-sm border border-pod-border transition-colors {canAddMount
            ? 'cursor-pointer bg-accent text-foreground hover:bg-accent/80'
            : 'text-muted-foreground/40'}"
          onclick={submitMount}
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
    {:else}
      {@render removableChips(
        statsStore.config.repos.map((r) => ({
          key: repoTargetId(r.host, r.path),
          label: `${r.host}:${r.path}`,
          onRemove: () => void statsStore.removeRepo(r.host, r.path),
        })),
        "sidebar.stats.remove_repo_title",
      )}

      <div class="flex items-center gap-1">
        <input
          type="text"
          list="sidebar-stats-hosts-list"
          bind:value={repoHost}
          onkeydown={(e) => onTextKeydown(e, submitRepo)}
          placeholder={copyPlain("sidebar.stats.host_placeholder")}
          aria-label={copyPlain("sidebar.stats.host_placeholder")}
          class="h-5 w-20 min-w-0 rounded-sm border border-pod-border bg-background/80 px-1.5 text-3xs text-foreground outline-none focus:border-ring"
        />
        <input
          type="text"
          bind:value={repoPath}
          onkeydown={(e) => onTextKeydown(e, submitRepo)}
          placeholder={copyPlain("sidebar.stats.repo_placeholder")}
          aria-label={copyPlain("sidebar.stats.repo_placeholder")}
          class="h-5 min-w-0 flex-1 rounded-sm border border-pod-border bg-background/80 px-1.5 text-3xs text-foreground outline-none focus:border-ring"
        />
        <button
          type="button"
          disabled={!canAddRepo}
          aria-label={copyPlain("sidebar.stats.add_repo_title")}
          class="inline-flex size-5 shrink-0 items-center justify-center rounded-sm border border-pod-border transition-colors {canAddRepo
            ? 'cursor-pointer bg-accent text-foreground hover:bg-accent/80'
            : 'text-muted-foreground/40'}"
          onclick={submitRepo}
        >
          <Icon name="plus" class="size-3" />
        </button>
      </div>
    {/if}
  {/if}
</div>
