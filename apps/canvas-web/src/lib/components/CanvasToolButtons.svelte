<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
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
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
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
    shortcut: string;
    icon: Component<{ class?: string }>;
  }

  const TOOLS: ToolDef[] = [
    { mode: "select", actionId: "tool.select", copyId: "toolbar.tool_select", shortcut: "V", icon: MousePointer2 },
    { mode: "lasso", actionId: "tool.lasso", copyId: "toolbar.tool_lasso", shortcut: "L", icon: Lasso },
    { mode: "hand", actionId: "tool.hand", copyId: "toolbar.tool_hand", shortcut: "H", icon: Hand },
    { mode: "text", actionId: "tool.text", copyId: "toolbar.tool_text", shortcut: "T", icon: Type },
    { mode: "section", actionId: "tool.section", copyId: "toolbar.tool_section", shortcut: "⇧S", icon: SquareDashed },
    {
      mode: "connector",
      actionId: "tool.connector",
      copyId: "toolbar.tool_connector",
      shortcut: "A",
      icon: CornerDownRight,
    },
    { mode: "ink", actionId: "tool.ink", copyId: "toolbar.tool_ink", shortcut: "P", icon: PenTool },
    { mode: "eraser", actionId: "tool.eraser", copyId: "toolbar.tool_eraser", shortcut: "E", icon: Eraser },
  ];

  const newCardLabel = $derived(copyText(copyStore, "toolbar.add_card").text);
</script>

{#each TOOLS as tool (tool.mode)}
  {@const Icon = tool.icon}
  {@const label = copyText(copyStore, tool.copyId).text}
  <CanvasTooltip copyId={tool.copyId} shortcut={tool.shortcut} side="top">
    <Button
      variant={toolMode === tool.mode ? "default" : "ghost"}
      aria-pressed={toolMode === tool.mode}
      aria-label={label}
      data-tool-button={tool.mode}
      class="h-9 w-8 px-0 md:size-9"
      onclick={() => onRunAction(tool.actionId)}
    >
      <Icon class="size-4" />
    </Button>
  </CanvasTooltip>
{/each}

<Separator />

<CanvasTooltip copyId="toolbar.add_card" shortcut="S" side="top">
  <Button
    aria-label={newCardLabel}
    data-tool-button="add_card"
    class="h-9 w-8 px-0 md:size-9"
    onclick={() => onRunAction("board.create_card")}
  >
    <Plus class="size-4" />
  </Button>
</CanvasTooltip>
