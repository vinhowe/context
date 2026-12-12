<script lang="ts">
  import { Button, Icon, Tooltip, cn } from "@context/ui";

  import { copy, plain } from "../lib/copy";
  import {
    agentTerminalSummaries,
    clearTerminalSession,
    defaultTerminalCwd,
    openTerminalSession,
  } from "../lib/t3Terminal";

  /**
   * Terminal action strip (Clear + Restart + optional Close) shared between single-pane
   * `TerminalPane` topbars and split-view `WorkspacePane` headers.
   */
  const {
    environmentId,
    threadId,
    terminalId,
    cwd,
    worktreePath = null,
    compact = false,
    onClear,
    onRestart,
    onClose,
  }: {
    environmentId: string;
    threadId: string;
    terminalId: string;
    cwd?: string | undefined;
    worktreePath?: string | null | undefined;
    compact?: boolean | undefined;
    onClear?: (() => void) | undefined;
    onRestart?: (() => void) | undefined;
    onClose?: (() => void) | undefined;
  } = $props();

  function runClear(event: MouseEvent): void {
    event.stopPropagation();
    if (onClear) {
      onClear();
      return;
    }
    void clearTerminalSession(environmentId, threadId, terminalId);
  }

  function runRestart(event: MouseEvent): void {
    event.stopPropagation();
    if (onRestart) {
      onRestart();
      return;
    }
    const summary = agentTerminalSummaries().find(
      (s) => s.environmentId === environmentId && s.threadId === threadId && s.terminalId === terminalId,
    );
    const resolvedCwd = summary?.cwd ?? cwd ?? defaultTerminalCwd(environmentId, threadId);
    void openTerminalSession({
      environmentId,
      threadId,
      terminalId,
      cwd: resolvedCwd,
      worktreePath,
    });
  }

  function runClose(event: MouseEvent): void {
    event.stopPropagation();
    onClose?.();
  }
</script>

<div data-no-drag class="flex shrink-0 items-center gap-0.5">
  <Tooltip label={plain(copy("agents.terminal.clear"))} shortcut="⌘K" side="bottom">
    <Button
      variant="ghost"
      size="icon-xs"
      tabindex={-1}
      data-action="terminal-clear"
      aria-label={plain(copy("agents.terminal.clear"))}
      class={cn(compact && "text-muted-foreground")}
      onclick={runClear}
    >
      <Icon name="eraser" class="size-3" />
    </Button>
  </Tooltip>
  <Tooltip label={plain(copy("agents.terminal.restart"))} side="bottom">
    <Button
      variant="ghost"
      size="icon-xs"
      tabindex={-1}
      data-action="terminal-restart"
      aria-label={plain(copy("agents.terminal.restart"))}
      class={cn(compact && "text-muted-foreground")}
      onclick={runRestart}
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
        data-action="terminal-close"
        aria-label={plain(copy("agents.terminal.close"))}
        class={cn(compact && "text-muted-foreground")}
        onclick={runClose}
      >
        <Icon name="x" class="size-3" />
      </Button>
    </Tooltip>
  {/if}
</div>
