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
  }

  const { toolMode, onRunAction }: Props = $props();

  const copyStore = getCopyStore();

  interface ToolDef {
    idx: number;
    mode: ToolMode;
    actionId: string;
    copyId: string;
    shortcut: string;
    icon: IconName;
  }

  const TOOLS: readonly ToolDef[] = [
    {
      idx: 0,
      mode: "select",
      actionId: "tool.select",
      copyId: "toolbar.tool_select",
      shortcut: "V",
      icon: "cursor",
    },
    { idx: 1, mode: "lasso", actionId: "tool.lasso", copyId: "toolbar.tool_lasso", shortcut: "L", icon: "lasso" },
    { idx: 2, mode: "hand", actionId: "tool.hand", copyId: "toolbar.tool_hand", shortcut: "H", icon: "hand" },
    { idx: 3, mode: "text", actionId: "tool.text", copyId: "toolbar.tool_text", shortcut: "T", icon: "type" },
    { idx: 4, mode: "card", actionId: "tool.card", copyId: "toolbar.tool_card", shortcut: "S", icon: "sticky-note" },
    {
      idx: 5,
      mode: "section",
      actionId: "tool.section",
      copyId: "toolbar.tool_section",
      shortcut: "⇧S",
      icon: "section",
    },
    {
      idx: 6,
      mode: "connector",
      actionId: "tool.connector",
      copyId: "toolbar.tool_connector",
      shortcut: "A",
      icon: "connector",
    },
    { idx: 7, mode: "ink", actionId: "tool.ink", copyId: "toolbar.tool_ink", shortcut: "P", icon: "pen" },
    { idx: 8, mode: "eraser", actionId: "tool.eraser", copyId: "toolbar.tool_eraser", shortcut: "E", icon: "eraser" },
  ];

  // Three semantic Island Pods: Navigate/Select, Structure, Draw
  const PODS: readonly (readonly ToolDef[])[] = [TOOLS.slice(0, 3), TOOLS.slice(3, 7), TOOLS.slice(7, 9)];

  let dockEl: HTMLDivElement | undefined = $state();
  let canvasEl: HTMLCanvasElement | undefined = $state();
  const buttonEls = $state<(HTMLButtonElement | null)[]>(
    Array.from({ length: TOOLS.length }, (): HTMLButtonElement | null => null),
  );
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
            <Icon name={tool.icon} class={webgpuReady ? "size-4 opacity-0" : "size-4"} />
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
    transition: background 140ms ease;
    user-select: none;
    -webkit-user-select: none;
  }

  .pod-btn::before {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    opacity: 0;
    pointer-events: none;
    transform: translateY(0);
    transition:
      opacity 140ms ease,
      transform 160ms cubic-bezier(0.22, 1, 0.36, 1),
      box-shadow 160ms ease;
  }

  .pod-btn:hover {
    background: rgba(0, 0, 0, 0.045);
  }

  .pod-btn.active {
    color: var(--color-background);
  }

  .pod-btn.active:hover {
    background: transparent;
  }

  /* Extruded active keycap tile: crisp dimensional top bevel + solid bottom skirt */
  .pod-btn.active::before {
    opacity: 1;
    transform: translateY(-1.5px);
    background: linear-gradient(180deg, oklch(0.44 0 0) 0%, oklch(0.365 0 0) 100%);
    box-shadow:
      inset 0 2px 0 oklch(0.62 0 0 / 0.72),
      inset 0 0 0 1px oklch(0.56 0 0 / 0.28),
      inset 0 -1.5px 0 rgba(0, 0, 0, 0.36),
      0 2px 0 oklch(0.24 0 0),
      0 3.5px 6px rgba(0, 0, 0, 0.22),
      0 7px 16px rgba(0, 0, 0, 0.14);
  }

  .pod-btn.active:active::before {
    transform: translateY(0);
    box-shadow:
      inset 0 1.5px 0 oklch(0.58 0 0 / 0.55),
      inset 0 0 0 1px oklch(0.54 0 0 / 0.24),
      inset 0 -1px 0 rgba(0, 0, 0, 0.32),
      0 0.5px 0 oklch(0.24 0 0),
      0 2px 6px rgba(0, 0, 0, 0.18);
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

    :global(html:not([data-theme="light"]):not(.light)) .pod-btn.active:hover {
      background: transparent;
    }

    :global(html:not([data-theme="light"]):not(.light)) .pod-btn.active::before {
      background: linear-gradient(180deg, oklch(0.845 0 0) 0%, oklch(0.765 0 0) 100%);
      box-shadow:
        inset 0 2.5px 0 oklch(0.98 0 0 / 0.92),
        inset 0 0 0 1px oklch(0.94 0 0 / 0.42),
        inset 0 -1.5px 0 rgba(0, 0, 0, 0.16),
        0 2px 0 oklch(0.55 0 0),
        0 3.5px 8px rgba(0, 0, 0, 0.42),
        0 7px 18px rgba(0, 0, 0, 0.28);
    }

    :global(html:not([data-theme="light"]):not(.light)) .pod-btn.active:active::before {
      box-shadow:
        inset 0 1.5px 0 oklch(0.96 0 0 / 0.78),
        inset 0 0 0 1px oklch(0.92 0 0 / 0.34),
        inset 0 -1px 0 rgba(0, 0, 0, 0.14),
        0 0.5px 0 oklch(0.55 0 0),
        0 2px 6px rgba(0, 0, 0, 0.32);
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

  :global(html.dark) .pod-btn.active:hover,
  :global(html[data-theme="dark"]) .pod-btn.active:hover {
    background: transparent;
  }

  :global(html.dark) .pod-btn.active::before,
  :global(html[data-theme="dark"]) .pod-btn.active::before {
    background: linear-gradient(180deg, oklch(0.845 0 0) 0%, oklch(0.765 0 0) 100%);
    box-shadow:
      inset 0 2.5px 0 oklch(0.98 0 0 / 0.92),
      inset 0 0 0 1px oklch(0.94 0 0 / 0.42),
      inset 0 -1.5px 0 rgba(0, 0, 0, 0.16),
      0 2px 0 oklch(0.55 0 0),
      0 3.5px 8px rgba(0, 0, 0, 0.42),
      0 7px 18px rgba(0, 0, 0, 0.28);
  }

  :global(html.dark) .pod-btn.active:active::before,
  :global(html[data-theme="dark"]) .pod-btn.active:active::before {
    box-shadow:
      inset 0 1.5px 0 oklch(0.96 0 0 / 0.78),
      inset 0 0 0 1px oklch(0.92 0 0 / 0.34),
      inset 0 -1px 0 rgba(0, 0, 0, 0.14),
      0 0.5px 0 oklch(0.55 0 0),
      0 2px 6px rgba(0, 0, 0, 0.32);
  }

  .pod-pip {
    display: none;
  }
</style>
