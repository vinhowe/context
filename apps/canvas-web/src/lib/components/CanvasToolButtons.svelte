<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import {
    CornerDownRight,
    Eraser,
    Hand,
    Lasso,
    MousePointer2,
    PenTool,
    Plus,
    SquareDashed,
    Type,
  } from "@lucide/svelte";
  import type { Component } from "svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import ShortcutHint from "#lib/components/ui/kbd/ShortcutHint.svelte";
  import Separator from "#lib/components/ui/separator/Separator.svelte";
  import type { ToolMode } from "#lib/input";

  interface Props {
    toolMode: ToolMode;
    onRunAction: (actionId: string) => void;
  }

  const { toolMode, onRunAction }: Props = $props();

  const copyStore = getCopyStore();

  interface ToolDef {
    mode: ToolMode;
    actionId: string;
    copyId: string;
    title: string;
    shortcut: string;
    cornerKey?: string;
    icon: Component<{ class?: string }>;
  }

  const TOOLS: ToolDef[] = [
    {
      mode: "select",
      actionId: "tool.select",
      copyId: "toolbar.tool_select",
      title: "Select (V)",
      shortcut: "V",
      cornerKey: "V",
      icon: MousePointer2,
    },
    {
      mode: "lasso",
      actionId: "tool.lasso",
      copyId: "toolbar.tool_lasso",
      title: "Lasso (L)",
      shortcut: "L",
      cornerKey: "L",
      icon: Lasso,
    },
    {
      mode: "hand",
      actionId: "tool.hand",
      copyId: "toolbar.tool_hand",
      title: "Hand / Pan (H)",
      shortcut: "H",
      cornerKey: "H",
      icon: Hand,
    },
    {
      mode: "text",
      actionId: "tool.text",
      copyId: "toolbar.tool_text",
      title: "Text (T)",
      shortcut: "T",
      cornerKey: "T",
      icon: Type,
    },
    {
      mode: "section",
      actionId: "tool.section",
      copyId: "toolbar.tool_section",
      title: "Section (Shift+S)",
      shortcut: "⇧S",
      icon: SquareDashed,
    },
    {
      mode: "connector",
      actionId: "tool.connector",
      copyId: "toolbar.tool_connector",
      title: "Connector (A)",
      shortcut: "A",
      cornerKey: "A",
      icon: CornerDownRight,
    },
    {
      mode: "ink",
      actionId: "tool.ink",
      copyId: "toolbar.tool_ink",
      title: "Ink (P)",
      shortcut: "P",
      cornerKey: "P",
      icon: PenTool,
    },
    {
      mode: "eraser",
      actionId: "tool.eraser",
      copyId: "toolbar.tool_eraser",
      title: "Erase (E)",
      shortcut: "E",
      cornerKey: "E",
      icon: Eraser,
    },
  ];

  const newCardLabel = $derived(copyText(copyStore, "toolbar.add_card").text);
</script>

{#each TOOLS as tool (tool.mode)}
  {@const Icon = tool.icon}
  {@const label = copyText(copyStore, tool.copyId).text}
  <div class="group relative flex shrink-0">
    <Button
      variant={toolMode === tool.mode ? "default" : "ghost"}
      aria-pressed={toolMode === tool.mode}
      title={tool.title}
      data-tool-button={tool.mode}
      class="relative h-9 w-8 px-0 md:size-9"
      onclick={() => onRunAction(tool.actionId)}
    >
      <Icon class="size-4" />
      {#if tool.cornerKey}
        <span
          aria-hidden="true"
          class="pointer-events-none absolute right-1 bottom-0.5 hidden text-[9px] leading-none font-medium opacity-50 md:block"
        >
          {tool.cornerKey}
        </span>
      {/if}
      <span class="sr-only">{label}</span>
    </Button>
    <div
      role="tooltip"
      class="pointer-events-none absolute bottom-full left-1/2 z-30 mb-2.5 hidden -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-control border border-border bg-surface/95 px-2 py-1 text-xs font-medium text-foreground opacity-0 shadow-sm backdrop-blur transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 md:inline-flex"
    >
      <Copy id={tool.copyId} />
      <ShortcutHint shortcut={tool.shortcut} />
    </div>
  </div>
{/each}

<Separator />

<div class="group relative flex shrink-0">
  <Button
    title="New Card (S)"
    data-tool-button="add_card"
    class="relative h-9 w-8 px-0 md:size-9"
    onclick={() => onRunAction("board.create_card")}
  >
    <Plus class="size-4" />
    <span
      aria-hidden="true"
      class="pointer-events-none absolute right-1 bottom-0.5 hidden text-[9px] leading-none font-medium opacity-50 md:block"
    >
      S
    </span>
    <span class="sr-only">{newCardLabel}</span>
  </Button>
  <div
    role="tooltip"
    class="pointer-events-none absolute bottom-full left-1/2 z-30 mb-2.5 hidden -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-control border border-border bg-surface/95 px-2 py-1 text-xs font-medium text-foreground opacity-0 shadow-sm backdrop-blur transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 md:inline-flex"
  >
    <Copy id="toolbar.add_card" />
    <ShortcutHint shortcut="S" />
  </div>
</div>
