<script lang="ts">
  import { Button, Icon, Kbd, cn, type IconName } from "@context/ui";
  import type { Snippet } from "svelte";

  import type { Action } from "../keys/keymap";
  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import { issuesStore } from "../lib/issues.svelte";
  import { layout } from "../lib/layout.svelte";
  import { route } from "../lib/route.svelte";
  import type { EnvironmentId } from "../lib/t3";
  import type { AgentSurfaceIntent } from "../lib/types";
  import HeaderNavControls from "./HeaderNavControls.svelte";
  import Text from "./Text.svelte";

  /**
   * Outer sidebar chrome shared by standalone `@context/agents` (`Sidebar.svelte`) and host-owned
   * workspace sidebars (`ContextWindowApp` passing `sidebarBody`). Owns the drawer backdrop,
   * top navigation buttons, settings footer, and optional focus handoff (`onFocusBody`) without
   * coupling to the standalone thread list.
   */
  const {
    hasOutliner = false,
    hasCanvas = false,
    stageActive = false,
    activeSurface = null,
    active = false,
    navExtra,
    onPointerDown,
    onFocusBody,
    onOpenSettings,
    onExit,
    children,
    overlay,
  }: {
    hasOutliner?: boolean | undefined;
    hasCanvas?: boolean | undefined;
    stageActive?: boolean | undefined;
    activeSurface?: AgentSurfaceIntent | null | undefined;
    active?: boolean | undefined;
    navExtra?: Snippet | undefined;
    onPointerDown?: (() => void) | undefined;
    onFocusBody?: (() => void) | undefined;
    onOpenSettings?: ((environmentId?: EnvironmentId) => void) | undefined;
    onExit?: (() => void) | undefined;
    children: Snippet;
    overlay?: Snippet | undefined;
  } = $props();

  const settingsShortcut = $derived(
    typeof navigator !== "undefined" && navigator.userAgent.includes("Mac") ? "⌘," : "Ctrl+,",
  );

  const outlinerActive = $derived(stageActive ? activeSurface?.kind === "outliner" : route.current.view === "outliner");
  const canvasActive = $derived(stageActive ? activeSurface?.kind === "canvas" : route.current.view === "canvas");

  interface NavItem {
    readonly action: Action;
    readonly dataAction: string;
    readonly icon: IconName;
    readonly copyKey: string;
    readonly kbd: string;
    readonly active: boolean;
    readonly outline?: boolean;
    readonly showCounts?: boolean;
  }

  const navItems = $derived<readonly NavItem[]>([
    {
      action: "newThread",
      dataAction: "new-thread",
      icon: "plus",
      copyKey: "agents.sidebar.new_thread",
      kbd: "gn",
      active: route.current.view === "new",
      outline: true,
    },
    {
      action: "goIssues",
      dataAction: "go-issues",
      icon: "list-checks",
      copyKey: "agents.region.issues",
      kbd: "gi",
      active: route.current.view === "issues",
      showCounts: true,
    },
    ...(hasOutliner
      ? [
          {
            action: "goOutliner" as const,
            dataAction: "go-outliner",
            icon: "list-tree" as const,
            copyKey: "agents.region.outliner",
            kbd: "go",
            active: outlinerActive,
          },
        ]
      : []),
    ...(hasCanvas
      ? [
          {
            action: "goCanvas" as const,
            dataAction: "go-canvas",
            icon: "pen" as const,
            copyKey: "agents.region.canvas",
            kbd: "gc",
            active: canvasActive,
          },
        ]
      : []),
  ]);

  // invariant-ignore: no-unreasoned-effect -- registers keyboard focus handoff (`H` / `Cmd+Shift+E`) with the global nav store for host-owned sidebar bodies
  $effect(() => {
    if (!layout.sidebarVisible || !onFocusBody) return;
    return nav.register("sidebar", { ids: () => [], onActivate: () => onFocusBody() });
  });
</script>

{#if layout.sidebarVisible}
  {#if layout.sidebarOverlay}
    <button
      type="button"
      tabindex={-1}
      aria-label={plain(copy("agents.sidebar.close_label"))}
      data-sidebar-backdrop
      class="absolute inset-0 z-40 bg-background/60 backdrop-blur-[1px]"
      onclick={() => layout.closeDrawer()}
    ></button>
  {/if}
  <nav
    class={cn(
      "flex min-h-0 flex-col border-r bg-sidebar text-sidebar-foreground select-none",
      layout.sidebarOverlay && "absolute inset-y-0 left-0 z-40 w-[min(17rem,85vw)] shadow-xl",
    )}
    data-sidebar
    data-sidebar-overlay={layout.sidebarOverlay ? "" : undefined}
    data-active={active || undefined}
    onpointerdown={onPointerDown}
  >
    <header class="drag-region topbar-leading-inset flex h-(--topbar-height) shrink-0 items-center border-b pr-2">
      <HeaderNavControls {onExit} />
    </header>
    <div class="flex flex-col gap-1.5 p-2">
      {#each navItems as item (item.dataAction)}
        <Button
          variant={item.active ? "secondary" : item.outline ? "outline" : "ghost"}
          size="sm"
          class="w-full justify-between"
          tabindex={-1}
          aria-current={item.active ? "page" : undefined}
          data-action={item.dataAction}
          onclick={() => nav.run(item.action, 1)}
        >
          <span class="flex items-center gap-1.5">
            <Icon name={item.icon} />
            <span><Text text={copy(item.copyKey)} /></span>
            {#if item.showCounts}
              {#if issuesStore.verify.length > 0}
                <span class="rounded bg-warning/15 px-1 font-mono text-3xs text-warning">
                  {issuesStore.verify.length}v
                </span>
              {/if}
              {#if issuesStore.ready.length > 0}
                <span class="font-mono text-3xs text-muted-foreground">{issuesStore.ready.length}</span>
              {/if}
            {/if}
          </span>
          <Kbd>{item.kbd}</Kbd>
        </Button>
      {/each}
      {@render navExtra?.()}
    </div>
    {@render children()}
    {#if onOpenSettings}
      <div class="shrink-0 border-t border-sidebar-border px-2 py-1.5">
        <Button
          variant={route.current.view === "providers" ? "secondary" : "ghost"}
          size="sm"
          class={cn("w-full justify-between", route.current.view !== "providers" && "text-muted-foreground")}
          tabindex={-1}
          aria-current={route.current.view === "providers" ? "page" : undefined}
          data-action="open-settings"
          onclick={() => onOpenSettings()}
        >
          <span class="flex items-center gap-1.5">
            <Icon name="settings" class="size-3.5" />
            <span><Text text={copy("agents.settings.title")} /></span>
          </span>
          <Kbd>{settingsShortcut}</Kbd>
        </Button>
      </div>
    {/if}
    {@render overlay?.()}
  </nav>
{/if}
