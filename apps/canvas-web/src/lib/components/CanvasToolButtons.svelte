<script lang="ts">
  import { Copy } from "@context/dev-review";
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
  import Separator from "#lib/components/ui/separator/Separator.svelte";
  import type { ToolMode } from "#lib/input";

  interface Props {
    toolMode: ToolMode;
    compact?: boolean;
    onRunAction: (actionId: string) => void;
  }

  const { toolMode, compact = false, onRunAction }: Props = $props();

  interface ToolDef {
    mode: ToolMode;
    actionId: string;
    copyId: string;
    title: string;
    icon: Component<{ class?: string }>;
  }

  const TOOLS: ToolDef[] = [
    {
      mode: "select",
      actionId: "tool.select",
      copyId: "toolbar.tool_select",
      title: "Select (V)",
      icon: MousePointer2,
    },
    { mode: "lasso", actionId: "tool.lasso", copyId: "toolbar.tool_lasso", title: "Lasso (L)", icon: Lasso },
    { mode: "hand", actionId: "tool.hand", copyId: "toolbar.tool_hand", title: "Hand / Pan (H)", icon: Hand },
    { mode: "text", actionId: "tool.text", copyId: "toolbar.tool_text", title: "Text (T)", icon: Type },
    {
      mode: "section",
      actionId: "tool.section",
      copyId: "toolbar.tool_section",
      title: "Section (Shift+S)",
      icon: SquareDashed,
    },
    {
      mode: "connector",
      actionId: "tool.connector",
      copyId: "toolbar.tool_connector",
      title: "Connector (A)",
      icon: CornerDownRight,
    },
    { mode: "ink", actionId: "tool.ink", copyId: "toolbar.tool_ink", title: "Ink (P)", icon: PenTool },
    { mode: "eraser", actionId: "tool.eraser", copyId: "toolbar.tool_eraser", title: "Erase (E)", icon: Eraser },
  ];

  const btnClass = $derived(compact ? "h-9 w-8 px-0" : "px-2");
  const iconClass = $derived(compact ? "size-4" : "size-3.5");
</script>

{#each TOOLS as tool (tool.mode)}
  {@const Icon = tool.icon}
  <Button
    variant={toolMode === tool.mode ? "default" : "ghost"}
    aria-pressed={toolMode === tool.mode}
    title={tool.title}
    class={btnClass}
    onclick={() => onRunAction(tool.actionId)}
  >
    <Icon class={iconClass} />
    {#if compact}
      <span class="sr-only"><Copy id={tool.copyId} /></span>
    {:else}
      <Copy id={tool.copyId} />
    {/if}
  </Button>
{/each}

<Separator />

<Button title="New Card (S)" class={btnClass} onclick={() => onRunAction("board.create_card")}>
  <Plus class={iconClass} />
  {#if compact}
    <span class="sr-only"><Copy id="toolbar.add_card" /></span>
  {:else}
    <Copy id="toolbar.add_card" />
  {/if}
</Button>
