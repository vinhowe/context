<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { showCanvasToast } from "#lib/canvas-toast-state";
  import CanvasModalDialog from "#lib/components/CanvasModalDialog.svelte";
  import SegmentedToggle, { type SegmentedOption } from "#lib/components/SegmentedToggle.svelte";
  import { Button, Icon, watch } from "@context/ui";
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

  const TAB_OPTIONS: readonly SegmentedOption<FormatTab>[] = [
    { value: "prompt", copyId: "guest_mcp.tab_prompt" },
    { value: "json", copyId: "guest_mcp.tab_json" },
    { value: "cli", copyId: "guest_mcp.tab_cli" },
  ];

  const { open, onClose }: Props = $props();
  const copyStore = getCopyStore();
  const titleLabel = $derived(copyText(copyStore, "guest_mcp.title"));
  const closeLabel = $derived(copyText(copyStore, "guest_mcp.close"));

  let tab = $state<FormatTab>("prompt");
  let loadState = $state<LoadState>({ kind: "idle" });
  let clipboardError = $state<string | null>(null);
  let copied = $state(false);

  const activeText = $derived.by(() => {
    if (loadState.kind !== "ready") return "";
    const { mcp_url, token, role } = loadState.config;
    if (tab === "prompt") return formatGuestMcpPrompt(mcp_url, token, role);
    if (tab === "cli") return formatGuestMcpCliCommand(mcp_url, token);
    return formatGuestMcpSnippet(mcp_url, token);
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
</script>

<CanvasModalDialog
  {open}
  ariaLabel={titleLabel.text}
  titleCopyId="guest_mcp.title"
  subtitleCopyId="guest_mcp.subtitle"
  closeLabel={closeLabel.text}
  {onClose}
>
  <div class="flex items-center justify-between gap-2">
    <SegmentedToggle value={tab} options={TAB_OPTIONS} buttonClass="px-2.5" onChange={(v: FormatTab) => (tab = v)} />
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
    <Icon name={copied ? "check" : "copy"} class="size-3.5" />
    <Copy id={copied ? "guest_mcp.copied" : "guest_mcp.copy_button"} />
  </Button>
</CanvasModalDialog>
