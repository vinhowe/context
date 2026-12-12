<script lang="ts">
  // Full-featured T3 terminal pane powered by libghostty-vt WASM + T3's client-runtime
  // terminal attach/write/resize/clear streams (works identically for local and SSH machines).
  import { untrack } from "svelte";
  import type { TerminalBufferState } from "@t3tools/client-runtime/state/terminal";
  import { getTerminalLabel } from "@t3tools/shared/terminalLabels";
  import { Copy } from "@context/dev-review";
  import { Badge, Button, Icon, Tooltip, cn } from "@context/ui";

  import { copy, plain } from "../lib/copy";
  import { machines } from "../lib/machines";
  import {
    agentTerminalSummaries,
    clearTerminalSession,
    closeTerminalSession,
    defaultTerminalCwd,
    openTerminalSession,
  } from "../lib/t3Terminal";
  import type { GhosttySurface } from "../lib/terminal/ghosttySurface";
  import { mountTerminalAttachment } from "../lib/terminal/terminalAttachment";

  const {
    environmentId,
    threadId,
    terminalId,
    cwd,
    worktreePath = null,
    paneActive = true,
    showTopbar = true,
    onOpenUrl,
    onClose,
  }: {
    environmentId: string;
    threadId: string;
    terminalId: string;
    cwd?: string | undefined;
    worktreePath?: string | null | undefined;
    paneActive?: boolean | undefined;
    showTopbar?: boolean | undefined;
    onOpenUrl?: ((url: string) => void) | undefined;
    onClose?: (() => void) | undefined;
  } = $props();

  let mountEl = $state<HTMLDivElement | null>(null);
  let atBottom = $state(true);
  let status = $state<TerminalBufferState["status"]>("starting");
  let errorText = $state<string | null>(null);
  let surfaceRef = $state.raw<GhosttySurface | null>(null);

  const summary = $derived(
    agentTerminalSummaries().find(
      (s) => s.environmentId === environmentId && s.threadId === threadId && s.terminalId === terminalId,
    ) ?? null,
  );
  const machineLabel = $derived(machines().find((m) => m.id === environmentId)?.label ?? environmentId);
  const displayTitle = $derived(summary?.title ?? getTerminalLabel(terminalId));
  const displayCwd = $derived(summary?.cwd ?? cwd ?? "");

  function shortenCwd(path: string): string {
    return path.replace(/^\/(?:Users|home)\/[^/]+/, "~");
  }

  function handleClear(): void {
    void clearTerminalSession(environmentId, threadId, terminalId);
    surfaceRef?.focus();
  }

  function handleRestart(): void {
    const resolvedCwd = summary?.cwd ?? cwd ?? defaultTerminalCwd(environmentId, threadId);
    void openTerminalSession({
      environmentId,
      threadId,
      terminalId,
      cwd: resolvedCwd,
      worktreePath,
    }).then(() => surfaceRef?.focus());
  }

  function handleClose(): void {
    void closeTerminalSession(environmentId, { threadId, terminalId, deleteHistory: true });
    onClose?.();
  }

  // invariant-ignore: no-unreasoned-effect -- focuses Ghostty canvas input when this workspace pane becomes active
  $effect(() => {
    if (!paneActive || !surfaceRef) return;
    const raf = requestAnimationFrame(() => surfaceRef?.focus());
    return () => cancelAnimationFrame(raf);
  });

  // invariant-ignore: no-unreasoned-effect -- mounts GhosttySurface, T3 attach stream, and live theme observer
  $effect(() => {
    const element = mountEl;
    if (!element) return;
    const envId = environmentId;
    const tId = threadId;
    const termId = terminalId;
    const initialCwd = cwd;
    const wtPath = worktreePath;
    const mounted = untrack(() =>
      mountTerminalAttachment({
        element,
        environmentId: envId,
        threadId: tId,
        terminalId: termId,
        cwd: initialCwd,
        worktreePath: wtPath,
        autoFocus: paneActive,
        onClear: handleClear,
        onOpenUrl,
        onStatusChange: (nextStatus, nextError) => {
          status = nextStatus;
          errorText = nextError;
        },
        onScrollStateChange: (next) => (atBottom = next),
      }),
    );
    surfaceRef = mounted.surface;
    return () => {
      mounted.dispose();
      untrack(() => {
        if (surfaceRef === mounted.surface) surfaceRef = null;
      });
    };
  });
</script>

<div class="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background" data-terminal-pane={terminalId}>
  {#if showTopbar}
    <div class="flex h-(--topbar-height) shrink-0 items-center gap-2 border-b border-border bg-background px-2.5">
      <Icon name="terminal" class="size-3.5 shrink-0 text-muted-foreground" />
      <span class="min-w-0 truncate text-xs font-medium text-foreground">{displayTitle}</span>
      {#if summary?.hasRunningSubprocess}
        <span class="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true"></span>
      {/if}
      {#if displayCwd}
        <span class="hidden min-w-0 flex-1 truncate text-2xs text-muted-foreground @sm:inline" aria-label={displayCwd}>
          {shortenCwd(displayCwd)}
        </span>
      {:else}
        <span class="flex-1"></span>
      {/if}
      <Badge variant="outline" size="xs" class="shrink-0">{machineLabel}</Badge>
      <div class="flex shrink-0 items-center gap-0.5">
        <Tooltip label={plain(copy("agents.terminal.clear"))} shortcut="⌘K" side="bottom">
          <Button
            variant="ghost"
            size="icon-xs"
            tabindex={-1}
            aria-label={plain(copy("agents.terminal.clear"))}
            onclick={handleClear}
          >
            <Icon name="eraser" class="size-3" />
          </Button>
        </Tooltip>
        <Tooltip label={plain(copy("agents.terminal.restart"))} side="bottom">
          <Button
            variant="ghost"
            size="icon-xs"
            tabindex={-1}
            aria-label={plain(copy("agents.terminal.restart"))}
            onclick={handleRestart}
          >
            <Icon name="rotate-ccw" class="size-3" />
          </Button>
        </Tooltip>
        {#if onClose}
          <Tooltip label={plain(copy("agents.terminal.close"))} side="bottom">
            <Button
              variant="ghost"
              size="icon-xs"
              tabindex={-1}
              aria-label={plain(copy("agents.terminal.close"))}
              onclick={handleClose}
            >
              <Icon name="x" class="size-3" />
            </Button>
          </Tooltip>
        {/if}
      </div>
    </div>
  {/if}

  <div class="relative min-h-0 flex-1 overflow-hidden bg-background">
    <div bind:this={mountEl} class="h-full w-full"></div>

    {#if !atBottom}
      <div class="pointer-events-none absolute right-3 bottom-3 z-10">
        <Button
          variant="secondary"
          size="sm"
          tabindex={-1}
          class="pointer-events-auto h-6 px-2 text-2xs"
          onclick={() => surfaceRef?.scrollToBottom()}
        >
          <Icon name="chevron-down" class="size-3" />
          <span><Copy id="agents.terminal.jump_bottom" /></span>
        </Button>
      </div>
    {/if}

    {#if status === "exited" || status === "error"}
      <div
        class={cn(
          "absolute inset-x-3 bottom-3 z-10 flex items-center justify-between gap-2 rounded-control border px-2.5 py-1.5 text-xs shadow-sm",
          status === "error"
            ? "border-destructive/40 bg-background/95 text-destructive"
            : "border-border bg-background/95 text-muted-foreground",
        )}
      >
        <span class="min-w-0 truncate">
          {#if errorText}
            {errorText}
          {:else}
            <Copy id="agents.terminal.exited" />
          {/if}
        </span>
        <Button variant="outline" size="sm" tabindex={-1} class="h-6 px-2 text-2xs" onclick={handleRestart}>
          <Icon name="rotate-ccw" class="size-3" />
          <span><Copy id="agents.terminal.restart" /></span>
        </Button>
      </div>
    {/if}
  </div>
</div>
