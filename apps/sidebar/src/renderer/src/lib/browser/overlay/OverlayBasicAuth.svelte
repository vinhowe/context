<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, FloatingSurface, Icon } from "@context/ui";
  import { onMount } from "svelte";
  import type { BrowserOverlayAction } from "$shared/browser-overlay";
  import { copyPlain } from "../../copy";

  const {
    requestId,
    host,
    realm,
    onAction,
  }: {
    requestId: string;
    host: string;
    realm: string;
    onAction: (action: BrowserOverlayAction) => void;
  } = $props();

  let username = $state("");
  let password = $state("");
  let userEl = $state<HTMLInputElement | null>(null);

  onMount(() => {
    userEl?.focus();
  });

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    onAction({ type: "basic-auth", requestId, username, password });
  }

  function cancel(): void {
    onAction({ type: "basic-auth-cancel", requestId });
  }
</script>

<div
  class="fixed inset-0 z-50 grid place-items-center bg-background/55 p-4 outline-none"
  role="dialog"
  aria-modal="true"
  aria-label={copyPlain("browser.auth.title", { host })}
  tabindex={-1}
  data-modal-dialog="true"
  onpointerdown={(e) => {
    if (e.target === e.currentTarget) cancel();
  }}
>
  <FloatingSurface kind="dialog" class="w-full max-w-sm">
    <form class="flex flex-col gap-3" onsubmit={submit}>
      <div class="flex items-start gap-2.5">
        <Icon name="key" class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div class="min-w-0">
          <h2 class="truncate text-sm font-medium text-foreground">
            <Copy id="browser.auth.title" params={{ host }} />
          </h2>
          <p class="truncate text-xs text-muted-foreground">
            {#if realm}
              {realm}
            {:else}
              <Copy id="browser.auth.default_realm" />
            {/if}
          </p>
        </div>
      </div>

      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        <span><Copy id="browser.auth.username" /></span>
        <input
          bind:this={userEl}
          bind:value={username}
          type="text"
          autocomplete="username"
          class="h-8 rounded-control border border-border bg-background px-2.5 text-xs text-foreground transition-colors outline-none focus:border-ring focus:ring-2 focus:ring-ring/30 dark:bg-input/30"
        />
      </label>

      <label class="flex flex-col gap-1 text-xs text-muted-foreground">
        <span><Copy id="browser.auth.password" /></span>
        <input
          bind:value={password}
          type="password"
          autocomplete="current-password"
          class="h-8 rounded-control border border-border bg-background px-2.5 text-xs text-foreground transition-colors outline-none focus:border-ring focus:ring-2 focus:ring-ring/30 dark:bg-input/30"
        />
      </label>

      <div class="flex justify-end gap-2 pt-1">
        <Button variant="outline" size="default" onclick={cancel}>
          <Copy id="browser.auth.cancel" />
        </Button>
        <Button variant="default" size="default" type="submit">
          <Copy id="browser.auth.submit" />
        </Button>
      </div>
    </form>
  </FloatingSurface>
</div>
