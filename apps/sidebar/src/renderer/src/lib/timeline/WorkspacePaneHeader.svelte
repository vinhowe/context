<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, Tooltip, cn } from "@context/ui";
  import { copyPlain } from "../copy";

  type SurfaceIcon = "globe" | "bot" | "pen" | "list-tree" | "terminal" | "layout-grid";

  const {
    icon,
    title,
    subtitle = "",
    focused,
    zoomed,
    paneCount,
    canLinkLabel = null,
    onFocus,
    onLinkToWorkspace,
    onSwap,
    onSplitRight,
    onSplitDown,
    onToggleZoom,
    onClose,
  }: {
    icon: SurfaceIcon;
    title: string;
    subtitle?: string;
    focused: boolean;
    zoomed: boolean;
    paneCount: number;
    canLinkLabel?: string | null;
    onFocus: () => void;
    onLinkToWorkspace?: () => void;
    onSwap: () => void;
    onSplitRight: () => void;
    onSplitDown: () => void;
    onToggleZoom: () => void;
    onClose: () => void;
  } = $props();
</script>

<div
  class={cn(
    "flex h-7 shrink-0 items-center justify-between gap-1.5 border-b px-2 text-xs select-none transition-colors",
    focused
      ? "border-primary/40 bg-sidebar-accent/70 text-foreground"
      : "border-sidebar-border bg-sidebar text-muted-foreground",
  )}
  data-workspace-pane-header
  data-focused={focused ? "true" : undefined}
  role="presentation"
  onpointerdown={onFocus}
>
  <div class="flex min-w-0 flex-1 items-center gap-1.5">
    <span class={cn("size-1.5 shrink-0 rounded-full", focused ? "bg-primary" : "bg-muted-foreground/30")}></span>
    <Icon name={icon} class="size-3 shrink-0" />
    <span class={cn("truncate", focused && "font-medium")}>{title}</span>
    {#if subtitle}
      <span class="hidden truncate text-2xs text-muted-foreground/75 @sm:inline">{subtitle}</span>
    {/if}
    {#if zoomed && paneCount > 1}
      <button
        type="button"
        tabindex={-1}
        class="shrink-0 rounded-control bg-primary/15 px-1.5 py-0.5 text-3xs font-medium text-primary hover:bg-primary/25"
        onclick={(e: MouseEvent) => {
          e.stopPropagation();
          onToggleZoom();
        }}
      >
        <Copy id="browser.multiplex.zoomed_badge" params={{ count: paneCount }} />
      </button>
    {/if}
  </div>

  <div class="flex shrink-0 items-center gap-0.5">
    {#if canLinkLabel && onLinkToWorkspace}
      <Button
        variant="ghost"
        size="sm"
        tabindex={-1}
        class="h-5 px-1.5 text-3xs text-muted-foreground hover:text-foreground"
        onclick={(e: MouseEvent) => {
          e.stopPropagation();
          onLinkToWorkspace();
        }}
      >
        <Icon name="link" class="size-2.5" />
        <span class="max-w-24 truncate">{canLinkLabel}</span>
      </Button>
    {/if}
    <Tooltip label={copyPlain("browser.multiplex.swap_pane")} side="bottom">
      <Button
        variant="ghost"
        size="icon-xs"
        tabindex={-1}
        aria-label={copyPlain("browser.multiplex.swap_pane")}
        class="text-muted-foreground"
        onclick={(e: MouseEvent) => {
          e.stopPropagation();
          onSwap();
        }}
      >
        <Icon name="search" class="size-3" />
      </Button>
    </Tooltip>
    <Tooltip label={copyPlain("browser.multiplex.split_right")} shortcut="⌘\" side="bottom">
      <Button
        variant="ghost"
        size="icon-xs"
        tabindex={-1}
        aria-label={copyPlain("browser.multiplex.split_right")}
        class="text-muted-foreground"
        onclick={(e: MouseEvent) => {
          e.stopPropagation();
          onSplitRight();
        }}
      >
        <Icon name="distribute-h" class="size-3" />
      </Button>
    </Tooltip>
    <Tooltip label={copyPlain("browser.multiplex.split_down")} shortcut="⇧⌘\" side="bottom">
      <Button
        variant="ghost"
        size="icon-xs"
        tabindex={-1}
        aria-label={copyPlain("browser.multiplex.split_down")}
        class="text-muted-foreground"
        onclick={(e: MouseEvent) => {
          e.stopPropagation();
          onSplitDown();
        }}
      >
        <Icon name="distribute-v" class="size-3" />
      </Button>
    </Tooltip>
    {#if paneCount > 1}
      <Tooltip
        label={copyPlain(zoomed ? "browser.multiplex.unzoom_pane" : "browser.multiplex.zoom_pane")}
        shortcut="⇧⌘M"
        side="bottom"
      >
        <Button
          variant={zoomed ? "secondary" : "ghost"}
          size="icon-xs"
          tabindex={-1}
          aria-label={copyPlain(zoomed ? "browser.multiplex.unzoom_pane" : "browser.multiplex.zoom_pane")}
          class={cn(!zoomed && "text-muted-foreground")}
          onclick={(e: MouseEvent) => {
            e.stopPropagation();
            onToggleZoom();
          }}
        >
          <Icon name="maximize" class="size-3" />
        </Button>
      </Tooltip>
      <Tooltip label={copyPlain("browser.multiplex.close_pane")} shortcut="⌘W" side="bottom" align="end">
        <Button
          variant="ghost"
          size="icon-xs"
          tabindex={-1}
          aria-label={copyPlain("browser.multiplex.close_pane")}
          class="text-muted-foreground"
          onclick={(e: MouseEvent) => {
            e.stopPropagation();
            onClose();
          }}
        >
          <Icon name="x" class="size-3" />
        </Button>
      </Tooltip>
    {/if}
  </div>
</div>
