<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import {
    CornerDownRight,
    Eraser,
    Hand,
    Lasso,
    MousePointer2,
    PenTool,
    SquareDashed,
    StickyNote,
    Type,
  } from "@lucide/svelte";
  import { type Component, onMount } from "svelte";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import { Toolbar3DRenderer } from "#lib/gpu/toolbar-3d-renderer";
  import type { ToolMode } from "#lib/input";

  interface Props {
    toolMode: ToolMode;
    onRunAction: (actionId: string) => void;
  }

  const { toolMode, onRunAction }: Props = $props();

  const copyStore = getCopyStore();

  interface ToolDef {
    idx: number;
    mode: ToolMode;
    actionId: string;
    copyId: string;
    shortcut: string;
    icon: Component<{ class?: string }>;
  }

  const TOOLS: readonly ToolDef[] = [
    {
      idx: 0,
      mode: "select",
      actionId: "tool.select",
      copyId: "toolbar.tool_select",
      shortcut: "V",
      icon: MousePointer2,
    },
    { idx: 1, mode: "lasso", actionId: "tool.lasso", copyId: "toolbar.tool_lasso", shortcut: "L", icon: Lasso },
    { idx: 2, mode: "hand", actionId: "tool.hand", copyId: "toolbar.tool_hand", shortcut: "H", icon: Hand },
    { idx: 3, mode: "text", actionId: "tool.text", copyId: "toolbar.tool_text", shortcut: "T", icon: Type },
    { idx: 4, mode: "card", actionId: "tool.card", copyId: "toolbar.tool_card", shortcut: "S", icon: StickyNote },
    {
      idx: 5,
      mode: "section",
      actionId: "tool.section",
      copyId: "toolbar.tool_section",
      shortcut: "⇧S",
      icon: SquareDashed,
    },
    {
      idx: 6,
      mode: "connector",
      actionId: "tool.connector",
      copyId: "toolbar.tool_connector",
      shortcut: "A",
      icon: CornerDownRight,
    },
    { idx: 7, mode: "ink", actionId: "tool.ink", copyId: "toolbar.tool_ink", shortcut: "P", icon: PenTool },
    { idx: 8, mode: "eraser", actionId: "tool.eraser", copyId: "toolbar.tool_eraser", shortcut: "E", icon: Eraser },
  ];

  // Three semantic Island Pods: Navigate/Select, Structure, Draw
  const PODS: readonly (readonly ToolDef[])[] = [TOOLS.slice(0, 3), TOOLS.slice(3, 7), TOOLS.slice(7, 9)];

  let dockEl: HTMLDivElement | undefined = $state();
  let canvasEl: HTMLCanvasElement | undefined = $state();
  const buttonEls = $state<(HTMLButtonElement | null)[]>(new Array(TOOLS.length).fill(null));
  let renderer: Toolbar3DRenderer | null = null;
  let webgpuReady = $state(false);

  const activeIdx = $derived(
    Math.max(
      0,
      TOOLS.findIndex((t) => t.mode === toolMode),
    ),
  );

  $effect(() => {
    const idx = activeIdx;
    if (webgpuReady && renderer) {
      renderer.setActiveIndex(idx);
    }
  });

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
  class="pods-dock pointer-events-auto relative inline-flex max-w-full items-center gap-2 md:gap-3"
>
  <canvas bind:this={canvasEl} class="pods-canvas pointer-events-none absolute" aria-hidden="true"></canvas>

  {#each PODS as pod, podIndex (podIndex)}
    <div class="pod-group">
      {#each pod as tool (tool.mode)}
        {@const Icon = tool.icon}
        {@const label = copyText(copyStore, tool.copyId).text}
        {@const isActive = toolMode === tool.mode}
        <CanvasTooltip copyId={tool.copyId} shortcut={tool.shortcut} side="top">
          <button
            bind:this={buttonEls[tool.idx]}
            type="button"
            aria-pressed={isActive}
            aria-label={label}
            data-tool-button={tool.mode}
            class="pod-btn size-11 md:size-16 [@media(max-height:520px)]:size-11"
            class:active={isActive}
            onpointerenter={() => renderer?.setHoverIndex(tool.idx)}
            onpointerleave={() => {
              renderer?.setHoverIndex(-1);
              renderer?.setPressed(tool.idx, false);
            }}
            onpointerdown={() => renderer?.setPressed(tool.idx, true)}
            onpointerup={() => renderer?.setPressed(tool.idx, false)}
            onclick={() => onRunAction(tool.actionId)}
          >
            <Icon class={webgpuReady ? "size-4 opacity-0" : "size-4"} />
            <span class="pod-pip" aria-hidden="true"></span>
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

  /* Match-canvas Island Pods with high-contrast inverted active tile (Porcelain <-> Obsidian) */
  .pod-group {
    position: relative;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 7px;
    border-radius: 19px;
    background: rgba(255, 255, 255, 0.94);
    border: 1px solid rgba(0, 0, 0, 0.15);
    backdrop-filter: blur(22px);
    -webkit-backdrop-filter: blur(22px);
    box-shadow:
      0 14px 36px rgba(0, 0, 0, 0.1),
      0 1px 3px rgba(0, 0, 0, 0.1),
      inset 0 1px 0 rgba(255, 255, 255, 1),
      inset 0 -1px 0 rgba(0, 0, 0, 0.04);
  }

  .pod-btn {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    padding: 0;
    border-radius: 12px;
    background: transparent;
    color: var(--color-foreground);
    cursor: pointer;
    transition:
      background 140ms ease,
      box-shadow 140ms ease;
    user-select: none;
    -webkit-user-select: none;
  }

  .pod-btn:hover {
    background: rgba(0, 0, 0, 0.045);
  }

  .pod-btn.active {
    background: linear-gradient(180deg, oklch(0.425 0 0) 0%, oklch(0.375 0 0) 100%);
    color: var(--color-background);
    box-shadow:
      0 4px 14px rgba(0, 0, 0, 0.22),
      inset 0 1px 0 rgba(255, 255, 255, 0.16),
      inset 0 -1px 0 rgba(0, 0, 0, 0.24);
  }

  .pod-btn:focus-visible {
    outline: 2px solid var(--color-foreground);
    outline-offset: 2px;
  }

  @media (prefers-color-scheme: dark) {
    :global(html:not([data-theme="light"]):not(.light)) .pod-group {
      background: rgba(27, 27, 30, 0.88);
      border-color: rgba(255, 255, 255, 0.11);
      box-shadow:
        0 18px 50px rgba(0, 0, 0, 0.55),
        0 2px 10px rgba(0, 0, 0, 0.35),
        inset 0 1px 0 rgba(255, 255, 255, 0.09);
    }

    :global(html:not([data-theme="light"]):not(.light)) .pod-btn:hover {
      background: rgba(255, 255, 255, 0.06);
    }

    :global(html:not([data-theme="light"]):not(.light)) .pod-btn.active {
      background: linear-gradient(180deg, oklch(0.825 0 0) 0%, oklch(0.775 0 0) 100%);
      box-shadow:
        0 4px 14px rgba(0, 0, 0, 0.38),
        inset 0 1px 0 rgba(255, 255, 255, 0.5),
        inset 0 -1px 0 rgba(0, 0, 0, 0.14);
    }
  }

  :global(html.dark) .pod-group,
  :global(html[data-theme="dark"]) .pod-group {
    background: rgba(27, 27, 30, 0.88);
    border-color: rgba(255, 255, 255, 0.11);
    box-shadow:
      0 18px 50px rgba(0, 0, 0, 0.55),
      0 2px 10px rgba(0, 0, 0, 0.35),
      inset 0 1px 0 rgba(255, 255, 255, 0.09);
  }

  :global(html.dark) .pod-btn:hover,
  :global(html[data-theme="dark"]) .pod-btn:hover {
    background: rgba(255, 255, 255, 0.06);
  }

  :global(html.dark) .pod-btn.active,
  :global(html[data-theme="dark"]) .pod-btn.active {
    background: linear-gradient(180deg, oklch(0.825 0 0) 0%, oklch(0.775 0 0) 100%);
    box-shadow:
      0 4px 14px rgba(0, 0, 0, 0.38),
      inset 0 1px 0 rgba(255, 255, 255, 0.5),
      inset 0 -1px 0 rgba(0, 0, 0, 0.14);
  }

  .pod-pip {
    display: none;
  }
</style>
