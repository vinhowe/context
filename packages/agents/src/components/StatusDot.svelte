<script lang="ts">
  import { Icon, Tooltip, cn, type IconName } from "@context/ui";
  import { plain, variant } from "../lib/copy";
  import type { AgentThreadStatus } from "../lib/threadStatus";

  const {
    status,
    class: className = "",
  }: {
    status: string;
    class?: string;
  } = $props();

  const normalized = $derived<AgentThreadStatus>(
    status === "running" || status === "starting" || status === "queued"
      ? "working"
      : status === "completed" || status === "interrupted" || status === "cancelled" || status === "rolled_back"
        ? "idle"
        : (status as AgentThreadStatus),
  );

  const label = $derived(plain(variant("agents.sidebar.status_label", normalized)));

  const pulsing = $derived(normalized === "working" || normalized === "preparing");

  const glyph = $derived.by<{ readonly icon: IconName; readonly cls: string } | null>(() => {
    switch (normalized) {
      case "working":
      case "preparing":
        return null;
      case "done":
        return { icon: "check-circle", cls: "text-success" };
      case "input":
        return { icon: "message-question", cls: "text-warning" };
      case "approval":
        return { icon: "shield-question", cls: "text-warning" };
      case "request":
        return { icon: "message-square", cls: "text-warning" };
      case "plan_ready":
        return { icon: "list-checks", cls: "text-info" };
      case "failed":
        return { icon: "circle-alert", cls: "text-destructive" };
      case "limited":
        return { icon: "alert-triangle", cls: "text-warning" };
      case "waiting":
        return { icon: "hourglass", cls: "text-muted-foreground" };
      case "connecting":
      case "reconnecting":
      case "offline":
        return { icon: "wifi-off", cls: "text-muted-foreground/70" };
      case "idle":
        return null;
    }
  });
</script>

<Tooltip {label} side="top">
  {#if pulsing}
    <span
      class={cn("relative inline-flex size-3 shrink-0 items-center justify-center", className)}
      data-agent-status={normalized}
      aria-label={label}
    >
      <span class="absolute size-2.5 animate-pulse rounded-full bg-info/30 motion-reduce:animate-none"></span>
      <span class="relative size-1.5 rounded-full bg-info"></span>
    </span>
  {:else if glyph}
    <span
      class={cn("inline-flex size-3 shrink-0 items-center justify-center", className)}
      data-agent-status={normalized}
      aria-label={label}
    >
      <Icon name={glyph.icon} class={cn("size-3 shrink-0", glyph.cls)} />
    </span>
  {:else}
    <span
      class={cn("inline-flex size-3 shrink-0 items-center justify-center", className)}
      data-agent-status={normalized}
      aria-label={label}
    >
      <span class="size-1.5 rounded-full bg-muted-foreground/35"></span>
    </span>
  {/if}
</Tooltip>
