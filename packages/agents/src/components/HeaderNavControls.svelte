<script lang="ts">
  import { Icon, cn, type IconName } from "@context/ui";

  import { copy, plain } from "../lib/copy";
  import { layout } from "../lib/layout.svelte";
  import { mruStore } from "../lib/mru.svelte";
  import { route } from "../lib/route.svelte";

  const { onExit }: { onExit?: (() => void) | undefined } = $props();

  const btnBase =
    "inline-flex size-6 shrink-0 items-center justify-center rounded-control text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground";

  interface NavBtn {
    readonly action: string;
    readonly icon: IconName;
    readonly label: string;
    readonly disabled?: boolean;
    readonly expanded?: boolean;
    readonly onClick: () => void;
  }

  const buttons = $derived<readonly NavBtn[]>([
    {
      action: "toggle-sidebar",
      icon: "panel-left",
      label: plain(copy(layout.sidebarVisible ? "agents.sidebar.collapse" : "agents.sidebar.expand")),
      expanded: layout.sidebarVisible,
      onClick: () => layout.toggleSidebar(),
    },
    ...(onExit
      ? [
          {
            action: "exit-agents",
            icon: "arrow-left" as const,
            label: plain(copy("agents.keys.exit")),
            onClick: onExit,
          },
        ]
      : []),
    {
      action: "nav-back",
      icon: "arrow-left",
      label: plain(copy("agents.header.back")),
      disabled: !route.canGoBack,
      onClick: () => route.goBack(),
    },
    {
      action: "nav-forward",
      icon: "arrow-right",
      label: plain(copy("agents.header.forward")),
      disabled: !route.canGoForward,
      onClick: () => route.goForward(),
    },
    {
      action: "open-search",
      icon: "search",
      label: plain(copy("agents.header.search")),
      onClick: () => mruStore.openQuick(),
    },
  ]);
</script>

<div data-no-drag class="flex shrink-0 items-center gap-0.5">
  {#each buttons as btn (btn.action)}
    <button
      type="button"
      tabindex={-1}
      data-no-drag={btn.action === "toggle-sidebar" ? "" : undefined}
      data-action={btn.action}
      aria-label={btn.label}
      aria-expanded={btn.expanded}
      disabled={btn.disabled}
      onclick={btn.onClick}
      class={cn(btnBase, btn.disabled !== undefined && "disabled:pointer-events-none disabled:opacity-35")}
    >
      <Icon name={btn.icon} class="size-3.5" strokeWidth={1.75} />
    </button>
  {/each}
</div>
