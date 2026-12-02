<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Separator } from "@context/ui";
  import Lock from "@lucide/svelte/icons/lock";
  import RotateCcw from "@lucide/svelte/icons/rotate-ccw";
  import ShieldAlert from "@lucide/svelte/icons/shield-alert";
  import ShieldOff from "@lucide/svelte/icons/shield-off";
  import X from "@lucide/svelte/icons/x";
  import {
    clampPopoverPosition,
    OVERLAY_META,
    type BrowserOverlayAction,
    type BrowserSiteInfo,
    type OverlayRect,
  } from "$shared/browser-overlay";
  import { copyPlain } from "../../copy";

  const {
    anchor,
    info,
    onAction,
  }: {
    anchor: OverlayRect;
    info: BrowserSiteInfo;
    onAction: (action: BrowserOverlayAction) => void;
  } = $props();

  const pos = $derived(
    clampPopoverPosition(anchor, OVERLAY_META["site-info"].width, {
      width: window.innerWidth,
      height: window.innerHeight,
    }),
  );
</script>

<div
  class="fixed inset-0 z-50"
  role="presentation"
  data-modal-dialog="true"
  onpointerdown={(e) => {
    if (e.target === e.currentTarget) onAction({ type: "dismiss" });
  }}
>
  <div
    role="dialog"
    aria-label={copyPlain("browser.site_info.title")}
    tabindex={-1}
    class="fixed flex w-80 flex-col gap-3 rounded-popover border border-border bg-popover p-3 text-popover-foreground shadow-xl outline-none"
    style={`left: ${pos.left}px; top: ${pos.top}px;`}
  >
    <div class="flex items-start justify-between gap-2">
      <div class="flex min-w-0 items-center gap-2">
        {#if info.security === "secure"}
          <Lock class="size-4 shrink-0 text-foreground" />
        {:else if info.security === "cert-override"}
          <ShieldAlert class="size-4 shrink-0 text-destructive" />
        {:else if info.security === "insecure"}
          <ShieldOff class="size-4 shrink-0 text-muted-foreground" />
        {:else}
          <Lock class="size-4 shrink-0 text-muted-foreground" />
        {/if}
        <div class="min-w-0">
          <div class="truncate text-xs font-medium text-foreground">{info.host || info.url}</div>
          <div class="text-2xs text-muted-foreground">
            <Copy id="browser.site_info.security" variant={info.security} />
          </div>
        </div>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={copyPlain("browser.site_info.close")}
        class="shrink-0 text-muted-foreground"
        onclick={() => onAction({ type: "dismiss" })}
      >
        <X class="size-3.5" />
      </Button>
    </div>

    {#if info.security === "cert-override"}
      <Button
        variant="destructive"
        size="default"
        class="w-full"
        onclick={() => onAction({ type: "cert-revoke", host: info.host })}
      >
        <RotateCcw />
        <Copy id="browser.site_info.revoke_cert" />
      </Button>
    {/if}

    <Separator orientation="horizontal" />

    <div class="flex flex-col gap-2">
      <div class="text-2xs font-medium text-muted-foreground">
        <Copy id="browser.site_info.permissions_heading" />
      </div>
      {#if info.permissions.length === 0}
        <p class="text-xs text-muted-foreground">
          <Copy id="browser.site_info.permissions_empty" />
        </p>
      {:else}
        <div class="flex flex-col gap-1.5">
          {#each info.permissions as entry (entry.permission)}
            <div class="flex items-center justify-between gap-2 text-xs">
              <span class="truncate text-foreground">
                <Copy id="browser.site_info.permission" variant={entry.permission} />
              </span>
              <div class="flex shrink-0 items-center gap-1">
                <Button
                  variant={entry.decision === "allow" ? "secondary" : "outline"}
                  size="sm"
                  onclick={() =>
                    onAction({
                      type: "permission-set",
                      origin: info.origin,
                      permission: entry.permission,
                      decision: entry.decision === "allow" ? "block" : "allow",
                    })}
                >
                  <Copy
                    id={entry.decision === "allow"
                      ? "browser.site_info.perm_allowed"
                      : "browser.site_info.perm_blocked"}
                  />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={copyPlain("browser.site_info.perm_reset")}
                  class="text-muted-foreground"
                  onclick={() =>
                    onAction({
                      type: "permission-set",
                      origin: info.origin,
                      permission: entry.permission,
                      decision: "reset",
                    })}
                >
                  <X />
                </Button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>
</div>
