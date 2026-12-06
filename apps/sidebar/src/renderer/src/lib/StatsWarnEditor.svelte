<script lang="ts">
  // Compact inline warning-threshold editor for global default or per-machine disk warning points.
  import { Icon } from "@context/ui";
  import { Copy } from "@context/dev-review";
  import { ruleForMachine, type WarnRule, type WarnUnit } from "$shared/stats";
  import { copyPlain } from "./copy";
  import { statsStore } from "./stats.svelte";
  import { focusRoot } from "./ui.svelte";

  const target = $derived(statsStore.editingTarget ?? "default");
  const isDefault = $derived(target === "default");
  const targetIsMemory = $derived(target.startsWith("mem:"));
  const targetMachine = $derived(
    isDefault
      ? null
      : (statsStore.disks.find((d) => d.id === target) ?? statsStore.memories.find((m) => m.id === target) ?? null),
  );
  const hasOverride = $derived(!isDefault && Boolean(statsStore.config.overrides[target]));
  const activeRule = $derived<WarnRule>(
    isDefault ? statsStore.config.defaultWarn : ruleForMachine(statsStore.config, target),
  );

  function commit(nextUnit: WarnUnit, rawText: string): void {
    const parsed = Number(rawText);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    const rule: WarnRule = { unit: nextUnit, value: parsed };
    if (isDefault) void statsStore.setDefaultRule(rule);
    else void statsStore.setMachineOverride(target, rule);
  }

  function pickUnit(nextUnit: WarnUnit): void {
    commit(nextUnit, String(nextUnit === "pct" ? 85 : 25));
  }

  function closeEditor(): void {
    statsStore.editingTarget = null;
    focusRoot();
  }

  function onInput(e: Event): void {
    const el = e.currentTarget as HTMLInputElement;
    commit(activeRule.unit, el.value);
  }

  function onInputKeydown(e: KeyboardEvent): void {
    e.stopPropagation();
    if (e.key === "Enter") {
      commit(activeRule.unit, (e.currentTarget as HTMLInputElement).value);
      closeEditor();
    } else if (e.key === "Escape") {
      closeEditor();
    }
  }
</script>

<div class="mt-1 flex flex-col gap-1 rounded-lg bg-(--color-pod-hover) px-2 py-1.5 text-3xs">
  <div class="flex items-center justify-between gap-1">
    <div class="flex min-w-0 items-center gap-1">
      <button
        type="button"
        class="cursor-pointer rounded-sm px-1 py-0.5 font-medium transition-colors {isDefault
          ? 'bg-accent text-foreground'
          : 'text-muted-foreground hover:text-foreground'}"
        onclick={() => {
          statsStore.editingTarget = "default";
        }}
      >
        <Copy id="sidebar.stats.warn_default" />
      </button>
      {#if targetMachine}
        <span
          class="inline-flex min-w-0 items-center gap-1 rounded-sm bg-accent px-1 py-0.5 font-medium text-foreground"
        >
          <Icon name={targetIsMemory ? "memory" : "hard-drive"} class="size-2.5 shrink-0 opacity-75" />
          <span class="truncate">{targetMachine.label}</span>
        </span>
      {/if}
      {#if hasOverride}
        <button
          type="button"
          class="cursor-pointer text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          onclick={() => void statsStore.setMachineOverride(target, null)}
        >
          <Copy id="sidebar.stats.warn_reset" />
        </button>
      {/if}
      <button
        type="button"
        class="cursor-pointer rounded-sm px-1 py-0.5 text-muted-foreground transition-colors hover:text-foreground"
        onclick={() => {
          statsStore.editingTarget = "hosts";
        }}
      >
        <Copy id="sidebar.stats.tab_hosts" />
      </button>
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

  <div class="flex items-center gap-1.5">
    <div class="inline-flex rounded-sm border border-pod-border bg-background/80 p-0.5">
      <button
        type="button"
        class="cursor-pointer rounded-sm px-1.5 py-0.5 transition-colors {activeRule.unit === 'pct'
          ? 'bg-accent font-medium text-foreground'
          : 'text-muted-foreground hover:text-foreground'}"
        onclick={() => pickUnit("pct")}
      >
        <Copy id="sidebar.stats.warn_unit_pct" />
      </button>
      <button
        type="button"
        class="cursor-pointer rounded-sm px-1.5 py-0.5 transition-colors {activeRule.unit === 'gb'
          ? 'bg-accent font-medium text-foreground'
          : 'text-muted-foreground hover:text-foreground'}"
        onclick={() => pickUnit("gb")}
      >
        <Copy id="sidebar.stats.warn_unit_gb" />
      </button>
    </div>

    <span class="text-muted-foreground">{activeRule.unit === "pct" ? ">=" : "<="}</span>
    <input
      type="number"
      min="1"
      max={activeRule.unit === "pct" ? 99 : 100000}
      step={activeRule.unit === "pct" ? 1 : 5}
      value={activeRule.value}
      oninput={onInput}
      onkeydown={onInputKeydown}
      aria-label={activeRule.unit === "pct" ? "Warning percent threshold" : "Warning GB left threshold"}
      class="h-5 w-12 rounded-sm border border-pod-border bg-background/80 px-1 text-right text-3xs font-medium text-foreground tabular-nums outline-none focus:border-ring"
    />
    <span class="text-muted-foreground">{activeRule.unit === "pct" ? "%" : "GB"}</span>
  </div>
</div>
