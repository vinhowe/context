<script lang="ts">
  import KeyRound from "@lucide/svelte/icons/key-round";
  import { onMount } from "svelte";
  import type { BrowserOverlayAction } from "$shared/browser-overlay";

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
  class="fixed inset-0 z-50 grid place-items-center bg-background/50 p-4"
  role="presentation"
  data-modal-dialog="true"
  onpointerdown={(e) => {
    if (e.target === e.currentTarget) cancel();
  }}
>
  <form
    class="flex w-full max-w-sm flex-col gap-3 rounded-lg border border-border bg-popover p-4 text-popover-foreground shadow-xl"
    onsubmit={submit}
  >
    <div class="flex items-start gap-2.5">
      <KeyRound class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div class="min-w-0">
        <h2 class="truncate text-sm font-medium text-foreground">Sign in to {host}</h2>
        <p class="truncate text-xs text-muted-foreground">{realm || "HTTP authentication required"}</p>
      </div>
    </div>

    <label class="flex flex-col gap-1 text-xs text-muted-foreground">
      <span>Username</span>
      <input
        bind:this={userEl}
        bind:value={username}
        type="text"
        autocomplete="username"
        class="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
      />
    </label>

    <label class="flex flex-col gap-1 text-xs text-muted-foreground">
      <span>Password</span>
      <input
        bind:value={password}
        type="password"
        autocomplete="current-password"
        class="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
      />
    </label>

    <div class="flex justify-end gap-2 pt-1">
      <button
        type="button"
        class="h-7 rounded-md border border-border px-3 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        onclick={cancel}
      >
        Cancel
      </button>
      <button
        type="submit"
        class="h-7 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90"
      >
        Sign in
      </button>
    </div>
  </form>
</div>
