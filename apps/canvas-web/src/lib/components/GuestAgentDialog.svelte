<script lang="ts">
  import { untrack } from "svelte";
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { showCanvasToast } from "#lib/canvas-toast-state";
  import { Button, FloatingSurface, Icon } from "@context/ui";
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

  const { open, onClose }: Props = $props();
  const copyStore = getCopyStore();
  const titleLabel = $derived(copyText(copyStore, "guest_mcp.title"));
  const closeLabel = $derived(copyText(copyStore, "guest_mcp.close"));

  let tab = $state<FormatTab>("prompt");
  let config = $state<GuestMcpConfig | null>(null);
  let loading = $state(false);
  let errorMsg = $state<string | null>(null);
  let copied = $state(false);
  let dialogEl: HTMLDialogElement | undefined = $state();

  const activeText = $derived.by(() => {
    if (!config) return "";
    if (tab === "prompt") return formatGuestMcpPrompt(config.mcp_url, config.token, config.role);
    if (tab === "cli") return formatGuestMcpCliCommand(config.mcp_url, config.token);
    return formatGuestMcpSnippet(config.mcp_url, config.token);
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

  // invariant-ignore: no-unreasoned-effect -- fetches guest MCP credentials from /api/session/mcp on demand when opened
  $effect(() => {
    if (!open) return;
    copied = false;
    errorMsg = null;
    if (untrack(() => config)) {
      loading = false;
      return;
    }
    let active = true;
    loading = true;
    void fetchGuestMcpConfig()
      .then((res) => {
        if (!active) return;
        config = res;
        loading = false;
      })
      .catch((err: unknown) => {
        if (!active) return;
        errorMsg = err instanceof Error ? err.message : "Could not load agent setup";
        loading = false;
      });
    return () => {
      active = false;
    };
  });

  async function handleCopy(): Promise<void> {
    if (!activeText) return;
    try {
      await navigator.clipboard.writeText(activeText);
      copied = true;
      showCanvasToast({ copy_id: "guest_mcp.copied", fallback: "Copied to clipboard", tone: "neutral" });
      window.setTimeout(() => {
        copied = false;
      }, 2_200);
    } catch {
      errorMsg = "Clipboard permission unavailable";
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
        {#if config}
          <div class="flex items-center gap-1.5 text-2xs text-muted-foreground">
            <span class="rounded bg-muted px-1.5 py-0.25 font-medium text-foreground">
              {config.role === "edit" ? "Edit" : "View"}
            </span>
            <span class="tabular-nums">{formatExpiryRemaining(config.exp)}</span>
          </div>
        {/if}
      </div>

      {#if loading}
        <div class="rounded-control border border-border bg-muted/40 px-3 py-4 text-xs text-muted-foreground">
          <Copy id="guest_mcp.loading" />
        </div>
      {:else if errorMsg}
        <div class="rounded-control border border-border bg-muted px-3 py-2 text-xs text-foreground">
          {errorMsg}
        </div>
      {:else if activeText}
        <pre
          class="max-h-52 overflow-auto rounded-control border border-border bg-background px-3 py-2.5 text-xs leading-relaxed break-all whitespace-pre-wrap text-foreground select-all">{activeText}</pre>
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
