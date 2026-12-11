<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { showCanvasToast } from "#lib/canvas-toast-state";
  import CanvasModalDialog from "#lib/components/CanvasModalDialog.svelte";
  import SegmentedToggle, { type SegmentedOption } from "#lib/components/SegmentedToggle.svelte";
  import { Button, Icon, Tooltip, watch } from "@context/ui";
  import {
    createShareLink,
    formatExpiryRemaining,
    formatGuestMcpSnippet,
    listShareLinks,
    mcpSnippetFromShareUrl,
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

  const ROLE_OPTIONS: readonly SegmentedOption<ShareRole>[] = [
    { value: "view", copyId: "share.role_view", icon: "eye" },
    { value: "edit", copyId: "share.role_edit", icon: "pencil" },
  ];

  const AGENT_OPTIONS: readonly SegmentedOption<boolean>[] = [
    { value: false, copyId: "share.agent_off" },
    { value: true, copyId: "share.agent_on", icon: "bot" },
  ];

  const TTL_OPTIONS: readonly SegmentedOption<number>[] = [
    { value: 86_400, label: "24h" },
    { value: 604_800, label: "7d" },
    { value: 2_592_000, label: "30d" },
  ];

  const copyStore = getCopyStore();
  const nicknamePlaceholder = $derived(copyText(copyStore, "share.nickname_placeholder"));
  const copyMcpLabel = $derived(copyText(copyStore, "share.copy_mcp"));
  const copyLinkLabel = $derived(copyText(copyStore, "share.copy"));
  const revokeLinkLabel = $derived(copyText(copyStore, "share.revoke"));
  const shareTitleLabel = $derived(copyText(copyStore, "share.title").text);
  const closeDialogLabel = $derived(copyText(copyStore, "share.close_dialog").text);

  interface SessionShareCreds {
    url: string;
    mcpSnippet?: string | undefined;
  }

  let role = $state<ShareRole>("view");
  let allowAgent = $state(false);
  let ttlSecs = $state<number>(604_800);
  let nickname = $state("");
  let configured = $state(true);
  let links = $state<ShareLinkItem[]>([]);
  let sessionCreds = $state<Record<string, SessionShareCreds>>({});
  let busy = $state(false);
  let copiedKey = $state<string | null>(null);
  let errorMsg = $state<string | null>(null);

  watch(
    () => open,
    (isOpen) => {
      if (!isOpen) return;
      errorMsg = null;
      void refreshLinks();
    },
  );

  async function refreshLinks(): Promise<void> {
    try {
      const res = await listShareLinks(boardId);
      configured = res.configured;
      links = res.links;
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Could not load share links";
    }
  }

  async function copyTextValue(text: string, key: string, kind: "url" | "mcp"): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      copiedKey = key;
      const copyId = kind === "mcp" ? "share.copied_mcp" : "share.copied";
      const fallback = kind === "mcp" ? "MCP config copied to clipboard" : "Link copied to clipboard";
      showCanvasToast({ copy_id: copyId, fallback, tone: "neutral" });
      window.setTimeout(() => {
        if (copiedKey === key) copiedKey = null;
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
        mcp: allowAgent,
        ttl_secs: ttlSecs,
        ...(trimmedNick ? { nickname: trimmedNick } : {}),
      });
      const mcpSnippet =
        created.mcp && created.mcp_url && created.token
          ? formatGuestMcpSnippet(created.mcp_url, created.token)
          : undefined;
      sessionCreds = { ...sessionCreds, [created.jti]: { url: created.url, mcpSnippet } };
      nickname = "";
      await copyTextValue(created.url, `${created.jti}:url`, "url");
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
</script>

<CanvasModalDialog
  {open}
  ariaLabel={shareTitleLabel}
  titleCopyId="share.title"
  subtitleCopyId="share.subtitle"
  closeLabel={closeDialogLabel}
  {onClose}
>
  {#if !configured}
    <div class="rounded-md border border-border bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
      <Copy id="share.not_configured" />
    </div>
  {/if}

  <div class="flex flex-col gap-2.5">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs font-medium text-muted-foreground"><Copy id="share.role_label" /></span>
      <SegmentedToggle value={role} options={ROLE_OPTIONS} onChange={(v: ShareRole) => (role = v)} />
    </div>

    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs font-medium text-muted-foreground"><Copy id="share.agent_label" /></span>
      <SegmentedToggle value={allowAgent} options={AGENT_OPTIONS} onChange={(v: boolean) => (allowAgent = v)} />
    </div>
    {#if allowAgent}
      <p class="text-2xs leading-snug text-muted-foreground">
        <Copy id="share.agent_webpage_hint" />
      </p>
    {/if}

    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs font-medium text-muted-foreground"><Copy id="share.ttl_label" /></span>
      <SegmentedToggle
        value={ttlSecs}
        options={TTL_OPTIONS}
        buttonClass="px-2.5 tabular-nums"
        onChange={(v: number) => (ttlSecs = v)}
      />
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
      <Icon name="link" class="size-3.5" />
      <Copy id={busy ? "share.creating" : "share.create_copy"} />
    </Button>

    {#if copiedKey}
      <div class="flex items-center gap-1.5 text-xs text-foreground">
        <Icon name="check" class="size-3.5" />
        <Copy id={copiedKey.endsWith(":mcp") ? "share.copied_mcp" : "share.copied"} />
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
        <Button variant="ghost" class="h-6 px-2 text-2xs text-muted-foreground" onclick={handleRevokeAll}>
          <Copy id="share.revoke_all" />
        </Button>
      {/if}
    </div>

    {#if links.length === 0}
      <p class="py-2 text-xs text-muted-foreground"><Copy id="share.no_links" /></p>
    {:else}
      <div class="flex max-h-44 flex-col gap-1.5 overflow-y-auto">
        {#each links as item (item.jti)}
          {@const creds = sessionCreds[item.jti]}
          {@const rowUrl = item.url ?? creds?.url}
          {@const rowMcpSnippet =
            creds?.mcpSnippet ?? (item.mcp && rowUrl ? mcpSnippetFromShareUrl(rowUrl) : undefined)}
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
              <div class="mt-0.5 flex items-center gap-1.5 text-2xs text-muted-foreground">
                <span class="rounded bg-muted px-1.5 py-0.25 font-medium text-foreground">
                  {item.role === "edit" ? "Edit" : "View"}
                </span>
                {#if item.mcp}
                  <span class="rounded bg-muted px-1.5 py-0.25 font-medium text-foreground">
                    <Copy id="share.badge_agent" />
                  </span>
                {/if}
                <span class="tabular-nums">{formatExpiryRemaining(item.exp)}</span>
              </div>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              {#if rowMcpSnippet}
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={copyMcpLabel.text}
                  onclick={() => copyTextValue(rowMcpSnippet, `${item.jti}:mcp`, "mcp")}
                >
                  <Icon name={copiedKey === `${item.jti}:mcp` ? "check" : "bot"} class="size-3.5" />
                </Button>
              {/if}
              {#if rowUrl}
                <Tooltip label={copyLinkLabel.text} side="top">
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={copyLinkLabel.text}
                    onclick={() => copyTextValue(rowUrl, `${item.jti}:url`, "url")}
                  >
                    <Icon name={copiedKey === `${item.jti}:url` ? "check" : "copy"} class="size-3.5" />
                  </Button>
                </Tooltip>
              {/if}
              <Tooltip label={revokeLinkLabel.text} side="top">
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={revokeLinkLabel.text}
                  onclick={() => handleRevoke(item.jti)}
                >
                  <Icon name="trash" class="size-3.5" />
                </Button>
              </Tooltip>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
</CanvasModalDialog>
