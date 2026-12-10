<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import { Icon, type IconName } from "@context/ui";
  import { onMount } from "svelte";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import { Toolbar3DRenderer } from "#lib/gpu/toolbar-3d-renderer";
  import type { ToolMode } from "#lib/input";

  interface Props {
    toolMode: ToolMode;
    onRunAction: (actionId: string) => void;
    onImportMediaFiles?: (files: readonly File[]) => void;
  }

  const { toolMode, onRunAction, onImportMediaFiles }: Props = $props();

  const copyStore = getCopyStore();

  interface DockItemDef {
    idx: number;
    key: string;
    mode?: ToolMode;
    actionId?: string;
    kind: "tool" | "action" | "media";
    copyId: string;
    shortcut?: string;
    icon: IconName;
  }

  const ITEMS: readonly DockItemDef[] = [
    {
      idx: 0,
      key: "select",
      mode: "select",
      actionId: "tool.select",
      kind: "tool",
      copyId: "toolbar.tool_select",
      shortcut: "V",
      icon: "cursor",
    },
    {
      idx: 1,
      key: "lasso",
      mode: "lasso",
      actionId: "tool.lasso",
      kind: "tool",
      copyId: "toolbar.tool_lasso",
      shortcut: "L",
      icon: "lasso",
    },
    {
      idx: 2,
      key: "hand",
      mode: "hand",
      actionId: "tool.hand",
      kind: "tool",
      copyId: "toolbar.tool_hand",
      shortcut: "H",
      icon: "hand",
    },
    {
      idx: 3,
      key: "text",
      mode: "text",
      actionId: "tool.text",
      kind: "tool",
      copyId: "toolbar.tool_text",
      shortcut: "T",
      icon: "type",
    },
    {
      idx: 4,
      key: "card",
      mode: "card",
      actionId: "tool.card",
      kind: "tool",
      copyId: "toolbar.tool_card",
      shortcut: "S",
      icon: "sticky-note",
    },
    {
      idx: 5,
      key: "section",
      mode: "section",
      actionId: "tool.section",
      kind: "tool",
      copyId: "toolbar.tool_section",
      shortcut: "⇧S",
      icon: "section",
    },
    {
      idx: 6,
      key: "connector",
      mode: "connector",
      actionId: "tool.connector",
      kind: "tool",
      copyId: "toolbar.tool_connector",
      shortcut: "A",
      icon: "connector",
    },
    {
      idx: 7,
      key: "ink",
      mode: "ink",
      actionId: "tool.ink",
      kind: "tool",
      copyId: "toolbar.tool_ink",
      shortcut: "P",
      icon: "pen",
    },
    {
      idx: 8,
      key: "eraser",
      mode: "eraser",
      actionId: "tool.eraser",
      kind: "tool",
      copyId: "toolbar.tool_eraser",
      shortcut: "E",
      icon: "eraser",
    },
    { idx: 9, key: "media", kind: "media", copyId: "toolbar.tool_media", icon: "image" },
    {
      idx: 10,
      key: "website",
      actionId: "insert.live_frame",
      kind: "action",
      copyId: "toolbar.tool_website",
      icon: "globe",
    },
  ];

  // Four semantic Island Pods: Navigate/Select, Structure, Draw, Insert (Media/Website).
  // Note: `plus` remains baked at index 11 in `toolbar-icons-bezier.json` for future use.
  const PODS: readonly (readonly DockItemDef[])[] = [
    ITEMS.slice(0, 3),
    ITEMS.slice(3, 7),
    ITEMS.slice(7, 9),
    ITEMS.slice(9, 11),
  ];

  let dockEl: HTMLDivElement | undefined = $state();
  let canvasEl: HTMLCanvasElement | undefined = $state();
  let mediaInputEl: HTMLInputElement | undefined = $state();
  const buttonEls = $state<(HTMLButtonElement | null)[]>(
    Array.from({ length: ITEMS.length }, (): HTMLButtonElement | null => null),
  );
  let renderer: Toolbar3DRenderer | null = null;
  let webgpuReady = $state(false);

  const dockMode = $derived<ToolMode>(toolMode === "highlighter" ? "ink" : toolMode);
  const activeIdx = $derived(
    Math.max(
      0,
      ITEMS.findIndex((item) => item.mode === dockMode),
    ),
  );

  $effect(() => {
    const idx = activeIdx;
    if (webgpuReady && renderer) {
      renderer.setActiveIndex(idx);
    }
  });

  function handleItemClick(item: DockItemDef): void {
    if ((item.kind === "tool" || item.kind === "action") && item.actionId) {
      onRunAction(item.actionId);
    } else if (item.kind === "media") {
      mediaInputEl?.click();
    }
  }

  function handleMediaFilesChange(e: Event): void {
    const input = e.currentTarget as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    input.value = "";
    if (files.length > 0) onImportMediaFiles?.(files);
  }

  onMount(() => {
    let cancelled = false;
    if (canvasEl && dockEl) {
      void Toolbar3DRenderer.create({
        canvas: canvasEl,
        dockEl,
        getButtons: () => buttonEls,
        initialActiveIdx: activeIdx,
      })
        .then((inst) => {
          if (cancelled) {
            inst?.dispose();
            return;
          }
          if (inst) {
            renderer = inst;
            webgpuReady = true;
            inst.setActiveIndex(activeIdx);
          }
        })
        .catch(() => {
          webgpuReady = false;
        });
    }
    return () => {
      cancelled = true;
      renderer?.dispose();
      renderer = null;
    };
  });
</script>

<div
  bind:this={dockEl}
  data-tool-dock
  data-pod-plane
  class="pods-dock pointer-events-auto relative inline-flex max-w-full items-center gap-1.5 md:gap-2"
>
  <canvas bind:this={canvasEl} class="pods-canvas pointer-events-none absolute" aria-hidden="true"></canvas>
  <input
    bind:this={mediaInputEl}
    type="file"
    accept="image/*,application/pdf"
    multiple
    class="sr-only"
    tabindex="-1"
    aria-hidden="true"
    onchange={handleMediaFilesChange}
  />

  {#each PODS as pod, podIndex (podIndex)}
    <div class="surface-pod relative inline-flex items-center gap-1 rounded-dock border p-(--inset-dock)">
      {#each pod as item (item.key)}
        {@const label = copyText(copyStore, item.copyId).text}
        {@const isActive = item.mode !== undefined && toolMode === item.mode}
        <CanvasTooltip copyId={item.copyId} {...item.shortcut ? { shortcut: item.shortcut } : {}} side="top">
          <button
            bind:this={buttonEls[item.idx]}
            type="button"
            aria-pressed={item.mode !== undefined ? isActive : undefined}
            aria-label={label}
            data-tool-button={item.key}
            class="pod-btn relative inline-flex size-10 cursor-pointer items-center justify-center rounded-dock-tile border-0 p-0 text-foreground transition-colors select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground md:size-13 [@media(max-height:520px)]:size-10 {isActive
              ? 'surface-pod-active'
              : 'bg-transparent hover:bg-pod-hover'}"
            onpointerenter={() => renderer?.setHoverIndex(item.idx)}
            onpointerleave={() => {
              renderer?.setHoverIndex(-1);
              renderer?.setPressed(item.idx, false);
            }}
            onpointerdown={() => renderer?.setPressed(item.idx, true)}
            onpointerup={() => renderer?.setPressed(item.idx, false)}
            onclick={() => handleItemClick(item)}
          >
            <Icon name={item.icon} class={webgpuReady ? "size-4 opacity-0" : "size-4"} />
          </button>
        </CanvasTooltip>
      {/each}
    </div>
  {/each}
</div>

<style>
  .pods-canvas {
    z-index: 2;
  }
</style>
