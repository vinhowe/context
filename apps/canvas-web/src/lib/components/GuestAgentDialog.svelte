<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { showCanvasToast } from "#lib/canvas-toast-state";
  import { Button, FloatingSurface, Icon, watch } from "@context/ui";
  import {
    fetchGuestMcpConfig,
    formatExpiryRemaining,
    formatGuestMcpCliCommand,
    formatGuestMcpPrompt,
    formatGuestMcpSnippet,
    type GuestMcpConfig,
  } from "#lib/guest";

  interface Props {
    open: boolean;
    onClose: () => void;
  }

  type FormatTab = "prompt" | "json" | "cli";
  type LoadState =
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "ready"; config: GuestMcpConfig }
    | { kind: "error"; message: string };

  const { open, onClose }: Props = $props();
  const copyStore = getCopyStore();
  const titleLabel = $derived(copyText(copyStore, "guest_mcp.title"));
  const closeLabel = $derived(copyText(copyStore, "guest_mcp.close"));

  let tab = $state<FormatTab>("prompt");
  let loadState = $state<LoadState>({ kind: "idle" });
  let clipboardError = $state<string | null>(null);
  let copied = $state(false);
  let dialogEl: HTMLDialogElement | undefined = $state();

  const activeText = $derived.by(() => {
    if (loadState.kind !== "ready") return "";
    const { mcp_url, token, role } = loadState.config;
    if (tab === "prompt") return formatGuestMcpPrompt(mcp_url, token, role);
    if (tab === "cli") return formatGuestMcpCliCommand(mcp_url, token);
    return formatGuestMcpSnippet(mcp_url, token);
  });

  // invariant-ignore: no-unreasoned-effect -- syncs native <dialog> top-layer modal state with the open prop
  $effect(() => {
    const el = dialogEl;
    if (!open || !el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  });

  watch(
    () => open,
    (isOpen) => {
      if (!isOpen) return;
      copied = false;
      clipboardError = null;
      if (loadState.kind === "ready") return;
      let active = true;
      loadState = { kind: "loading" };
      void fetchGuestMcpConfig()
        .then((res) => {
          if (active) loadState = { kind: "ready", config: res };
        })
        .catch((err: unknown) => {
          if (active) {
            loadState = {
              kind: "error",
              message: err instanceof Error ? err.message : "Could not load agent setup",
            };
          }
        });
      return () => {
        active = false;
      };
    },
  );

  async function handleCopy(): Promise<void> {
    if (!activeText) return;
    clipboardError = null;
    try {
      await navigator.clipboard.writeText(activeText);
      copied = true;
      showCanvasToast({ copy_id: "guest_mcp.copied", fallback: "Copied to clipboard", tone: "neutral" });
      window.setTimeout(() => {
        copied = false;
      }, 2_200);
    } catch {
      clipboardError = "Clipboard permission unavailable";
    }
  }

  function handleCancel(e: Event): void {
    e.preventDefault();
    onClose();
  }

  function handleNativeClose(): void {
    if (open) onClose();
  }

  function handleBackdropPointerDown(e: PointerEvent): void {
    if (e.target === dialogEl) onClose();
  }

  function stopKeyPropagation(e: KeyboardEvent): void {
    e.stopPropagation();
  }
</script>

{#if open}
  <dialog
    bind:this={dialogEl}
    aria-label={titleLabel.text}
    class="fixed inset-0 m-0 hidden h-full max-h-none w-full max-w-none items-start justify-center overflow-hidden border-0 bg-transparent px-3 pt-[max(1rem,min(2.5rem,8dvh),env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] text-inherit open:flex sm:px-4 backdrop:bg-background/55 backdrop:backdrop-blur-[2px]"
    oncancel={handleCancel}
    onclose={handleNativeClose}
    onpointerdown={handleBackdropPointerDown}
    onkeydown={stopKeyPropagation}
  >
    <FloatingSurface kind="dialog" class="flex max-h-full w-full max-w-md flex-col gap-3 overflow-y-auto">
      <div class="flex items-start justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold text-foreground"><Copy id="guest_mcp.title" /></h2>
          <p class="mt-0.5 text-xs text-muted-foreground"><Copy id="guest_mcp.subtitle" /></p>
        </div>
        <Button size="icon" variant="ghost" aria-label={closeLabel.text} onclick={onClose}>
          <Icon name="x" class="size-3.5" />
        </Button>
      </div>

      <div class="flex items-center justify-between gap-2">
        <div class="inline-flex rounded-panel border border-border bg-background p-1">
          <Button
            variant={tab === "prompt" ? "default" : "ghost"}
            class="h-6 px-2.5 text-xs"
            onclick={() => (tab = "prompt")}
          >
            <Copy id="guest_mcp.tab_prompt" />
          </Button>
          <Button
            variant={tab === "json" ? "default" : "ghost"}
            class="h-6 px-2.5 text-xs"
            onclick={() => (tab = "json")}
          >
            <Copy id="guest_mcp.tab_json" />
          </Button>
          <Button
            variant={tab === "cli" ? "default" : "ghost"}
            class="h-6 px-2.5 text-xs"
            onclick={() => (tab = "cli")}
          >
            <Copy id="guest_mcp.tab_cli" />
          </Button>
        </div>
        {#if loadState.kind === "ready"}
          <div class="flex items-center gap-1.5 text-2xs text-muted-foreground">
            <span class="rounded bg-muted px-1.5 py-0.25 font-medium text-foreground">
              {loadState.config.role === "edit" ? "Edit" : "View"}
            </span>
            <span class="tabular-nums">{formatExpiryRemaining(loadState.config.exp)}</span>
          </div>
        {/if}
      </div>

      {#if loadState.kind === "loading"}
        <div class="rounded-control border border-border bg-muted/40 px-3 py-4 text-xs text-muted-foreground">
          <Copy id="guest_mcp.loading" />
        </div>
      {:else if loadState.kind === "error"}
        <div class="rounded-control border border-border bg-muted px-3 py-2 text-xs text-foreground">
          {loadState.message}
        </div>
      {:else if activeText}
        <pre
          class="max-h-52 overflow-auto rounded-control border border-border bg-background px-3 py-2.5 text-xs leading-relaxed break-all whitespace-pre-wrap text-foreground select-all">{activeText}</pre>
      {/if}

      {#if clipboardError}
        <div class="rounded-control border border-border bg-muted px-3 py-2 text-xs text-foreground">
          {clipboardError}
        </div>
      {/if}

      <Button variant="default" disabled={!activeText} class="h-8 w-full" onclick={handleCopy}>
        {#if copied}
          <Icon name="check" class="size-3.5" />
          <Copy id="guest_mcp.copied" />
        {:else}
          <Icon name="copy" class="size-3.5" />
          <Copy id="guest_mcp.copy_button" />
        {/if}
      </Button>
    </FloatingSurface>
  </dialog>
{/if}
