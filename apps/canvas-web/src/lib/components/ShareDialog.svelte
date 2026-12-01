<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Check, Copy as CopyIcon, Eye, Link2, Pencil, Trash, X } from "@lucide/svelte";
  import { showCanvasToast } from "#lib/canvas-toast-state";
  import Button from "#lib/components/ui/button/Button.svelte";
  import {
    createShareLink,
    formatExpiryRemaining,
    listShareLinks,
    revokeShareLink,
    type ShareLinkItem,
    type ShareRole,
  } from "#lib/guest";

  interface Props {
    open: boolean;
    boardId: string;
    onClose: () => void;
  }

  const { open, boardId, onClose }: Props = $props();

  const TTL_PRESETS = [
    { label: "24h", secs: 86_400 },
    { label: "7d", secs: 604_800 },
    { label: "30d", secs: 2_592_000 },
  ] as const;

  const copyStore = getCopyStore();
  const nicknamePlaceholder = $derived(copyText(copyStore, "share.nickname_placeholder"));

  let role = $state<ShareRole>("view");
  let ttlSecs = $state<number>(604_800);
  let nickname = $state("");
  let configured = $state(true);
  let links = $state<ShareLinkItem[]>([]);
  let sessionUrls = $state<Record<string, string>>({});
  let busy = $state(false);
  let copiedJti = $state<string | null>(null);
  let errorMsg = $state<string | null>(null);
  let dialogEl: HTMLDialogElement | undefined = $state();

  $effect(() => {
    const el = dialogEl;
    if (!open || !el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  });

  $effect(() => {
    if (!open) return;
    errorMsg = null;
    void refreshLinks();
  });

  async function refreshLinks(): Promise<void> {
    try {
      const res = await listShareLinks(boardId);
      configured = res.configured;
      links = res.links;
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Could not load share links";
    }
  }

  async function copyUrl(url: string, jti: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(url);
      copiedJti = jti;
      showCanvasToast({ copy_id: "share.copied", fallback: "Link copied to clipboard", tone: "neutral" });
      window.setTimeout(() => {
        if (copiedJti === jti) copiedJti = null;
      }, 2_200);
    } catch {
      errorMsg = "Clipboard permission unavailable";
    }
  }

  async function handleCreate(): Promise<void> {
    if (busy) return;
    busy = true;
    errorMsg = null;
    try {
      const trimmedNick = nickname.trim();
      const created = await createShareLink({
        board_id: boardId,
        role,
        ttl_secs: ttlSecs,
        ...(trimmedNick ? { nickname: trimmedNick } : {}),
      });
      sessionUrls = { ...sessionUrls, [created.jti]: created.url };
      nickname = "";
      await copyUrl(created.url, created.jti);
      await refreshLinks();
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Could not create link";
    } finally {
      busy = false;
    }
  }

  async function handleRevoke(jti: string): Promise<void> {
    errorMsg = null;
    try {
      await revokeShareLink({ jti });
      links = links.filter((item) => item.jti !== jti);
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Could not revoke link";
    }
  }

  async function handleRevokeAll(): Promise<void> {
    errorMsg = null;
    try {
      await revokeShareLink({ board_id: boardId, revoke_all: true });
      links = [];
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Could not revoke links";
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
    aria-label="Share board"
    class="fixed inset-0 m-0 hidden h-full max-h-none w-full max-w-none items-start justify-center overflow-hidden border-0 bg-transparent px-3 pt-[max(1rem,min(2.5rem,8dvh),env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] text-inherit open:flex sm:px-4 backdrop:bg-foreground/15 backdrop:backdrop-blur-[2px]"
    oncancel={handleCancel}
    onclose={handleNativeClose}
    onpointerdown={handleBackdropPointerDown}
    onkeydown={stopKeyPropagation}
  >
    <div
      class="flex max-h-full w-full max-w-md flex-col gap-3 overflow-y-auto rounded-[calc(var(--radius-control)+var(--inset-panel))] border border-border bg-surface/95 p-3 shadow-xl backdrop-blur-xl"
    >
      <div class="flex items-start justify-between gap-2">
        <div>
          <h2 class="text-sm font-semibold text-foreground"><Copy id="share.title" /></h2>
          <p class="mt-0.5 text-xs text-muted-foreground"><Copy id="share.subtitle" /></p>
        </div>
        <Button size="icon" variant="ghost" aria-label="Close share dialog" onclick={onClose}>
          <X class="size-3.5" />
        </Button>
      </div>

      {#if !configured}
        <div class="rounded-md border border-border bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
          <Copy id="share.not_configured" />
        </div>
      {/if}

      <div class="flex flex-col gap-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-medium text-muted-foreground"><Copy id="share.role_label" /></span>
          <div class="inline-flex rounded-panel border border-border bg-background p-1">
            <Button
              variant={role === "view" ? "default" : "ghost"}
              class="h-6 px-2 text-xs"
              onclick={() => (role = "view")}
            >
              <Eye class="size-3" />
              <Copy id="share.role_view" />
            </Button>
            <Button
              variant={role === "edit" ? "default" : "ghost"}
              class="h-6 px-2 text-xs"
              onclick={() => (role = "edit")}
            >
              <Pencil class="size-3" />
              <Copy id="share.role_edit" />
            </Button>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-medium text-muted-foreground"><Copy id="share.ttl_label" /></span>
          <div class="inline-flex rounded-panel border border-border bg-background p-1">
            {#each TTL_PRESETS as preset (preset.secs)}
              <Button
                variant={ttlSecs === preset.secs ? "default" : "ghost"}
                class="h-6 px-2.5 text-xs tabular-nums"
                onclick={() => (ttlSecs = preset.secs)}
              >
                <span>{preset.label}</span>
              </Button>
            {/each}
          </div>
        </div>

        <label class="flex flex-col gap-1">
          <span class="text-xs font-medium text-muted-foreground"><Copy id="share.nickname_label" /></span>
          <input
            bind:value={nickname}
            type="text"
            maxlength="48"
            placeholder={nicknamePlaceholder.text}
            class="h-8 w-full rounded-control border border-border bg-background px-2.5 text-xs text-foreground outline-none focus:border-foreground/40 placeholder:text-muted-foreground"
          />
        </label>

        <Button variant="default" disabled={!configured || busy} class="h-8 w-full" onclick={handleCreate}>
          <Link2 class="size-3.5" />
          {#if busy}
            <Copy id="share.creating" />
          {:else}
            <Copy id="share.create_copy" />
          {/if}
        </Button>

        {#if copiedJti}
          <div class="flex items-center gap-1.5 text-xs text-foreground">
            <Check class="size-3.5" />
            <Copy id="share.copied" />
          </div>
        {/if}

        {#if errorMsg}
          <div class="rounded-md border border-border bg-muted px-2.5 py-1.5 text-xs text-foreground">
            {errorMsg}
          </div>
        {/if}
      </div>

      <div class="border-t border-border pt-2.5">
        <div class="mb-2 flex items-center justify-between">
          <span class="text-xs font-medium text-muted-foreground"><Copy id="share.active_links" /></span>
          {#if links.length > 1}
            <Button variant="ghost" class="h-6 px-2 text-[11px] text-muted-foreground" onclick={handleRevokeAll}>
              <Copy id="share.revoke_all" />
            </Button>
          {/if}
        </div>

        {#if links.length === 0}
          <p class="py-2 text-xs text-muted-foreground"><Copy id="share.no_links" /></p>
        {:else}
          <div class="flex max-h-44 flex-col gap-1.5 overflow-y-auto">
            {#each links as item (item.jti)}
              {@const url = sessionUrls[item.jti]}
              <div
                class="flex items-center justify-between gap-2 rounded-control border border-border bg-background/80 px-2.5 py-1.5"
              >
                <div class="flex min-w-0 flex-col">
                  <span class="truncate text-xs font-medium text-foreground">
                    {#if item.nickname}
                      {item.nickname}
                    {:else}
                      <Copy id="share.untitled" />
                    {/if}
                  </span>
                  <div class="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span class="rounded bg-muted px-1.5 py-0.25 font-medium text-foreground">
                      {item.role === "edit" ? "Edit" : "View"}
                    </span>
                    <span class="tabular-nums">{formatExpiryRemaining(item.exp)}</span>
                  </div>
                </div>
                <div class="flex shrink-0 items-center gap-1">
                  {#if url}
                    <Button size="icon" variant="ghost" title="Copy link" onclick={() => copyUrl(url, item.jti)}>
                      {#if copiedJti === item.jti}
                        <Check class="size-3.5" />
                      {:else}
                        <CopyIcon class="size-3.5" />
                      {/if}
                    </Button>
                  {/if}
                  <Button size="icon" variant="ghost" title="Revoke link" onclick={() => handleRevoke(item.jti)}>
                    <Trash class="size-3.5" />
                  </Button>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  </dialog>
{/if}
