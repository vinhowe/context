<script lang="ts">
  import Lock from "@lucide/svelte/icons/lock";
  import RotateCcw from "@lucide/svelte/icons/rotate-ccw";
  import ShieldAlert from "@lucide/svelte/icons/shield-alert";
  import ShieldOff from "@lucide/svelte/icons/shield-off";
  import X from "@lucide/svelte/icons/x";
  import {
    clampPopoverPosition,
    OVERLAY_META,
    type BrowserOverlayAction,
    type BrowserPermissionKind,
    type BrowserSiteInfo,
    type OverlayRect,
  } from "$shared/browser-overlay";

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

  const PERM_LABELS: Readonly<Record<BrowserPermissionKind, string>> = {
    media: "Camera & microphone",
    "display-capture": "Screen sharing",
    notifications: "Notifications",
    "clipboard-read": "Clipboard read",
    "clipboard-sanitized-write": "Clipboard write",
    "window-management": "Window placement",
  };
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
    class="fixed flex w-80 flex-col gap-3 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl"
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
            {#if info.security === "secure"}
              Connection is secure
            {:else if info.security === "cert-override"}
              Certificate error overridden
            {:else if info.security === "insecure"}
              Connection is not secure
            {:else}
              Internal page
            {/if}
          </div>
        </div>
      </div>
      <button
        type="button"
        title="Close"
        class="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        onclick={() => onAction({ type: "dismiss" })}
      >
        <X class="size-3.5" />
      </button>
    </div>

    {#if info.security === "cert-override"}
      <button
        type="button"
        class="flex h-7 items-center justify-center gap-1.5 rounded-md border border-destructive/40 px-2.5 text-xs text-destructive hover:bg-destructive/10"
        onclick={() => onAction({ type: "cert-revoke", host: info.host })}
      >
        <RotateCcw class="size-3" />
        <span>Revoke certificate override</span>
      </button>
    {/if}

    <div class="border-t border-border pt-2">
      <div class="mb-1.5 text-2xs font-medium text-muted-foreground">Site permissions</div>
      {#if info.permissions.length === 0}
        <p class="text-xs text-muted-foreground">No saved permissions for this site.</p>
      {:else}
        <div class="flex flex-col gap-1.5">
          {#each info.permissions as entry (entry.permission)}
            <div class="flex items-center justify-between gap-2 text-xs">
              <span class="truncate text-foreground">{PERM_LABELS[entry.permission]}</span>
              <div class="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  class="h-6 rounded-sm border px-2 text-2xs {entry.decision === 'allow'
                    ? 'border-ring bg-secondary text-secondary-foreground'
                    : 'border-border text-muted-foreground hover:bg-accent'}"
                  onclick={() =>
                    onAction({
                      type: "permission-set",
                      origin: info.origin,
                      permission: entry.permission,
                      decision: entry.decision === "allow" ? "block" : "allow",
                    })}
                >
                  {entry.decision === "allow" ? "Allowed" : "Blocked"}
                </button>
                <button
                  type="button"
                  title="Reset to ask"
                  class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                  onclick={() =>
                    onAction({
                      type: "permission-set",
                      origin: info.origin,
                      permission: entry.permission,
                      decision: "reset",
                    })}
                >
                  <X class="size-3" />
                </button>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>
</div>
