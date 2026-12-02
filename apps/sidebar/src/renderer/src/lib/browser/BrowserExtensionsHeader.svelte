<script lang="ts">
  import FolderPlus from "@lucide/svelte/icons/folder-plus";
  import Store from "@lucide/svelte/icons/store";
  import type { BrowserStore } from "./browser.svelte";
  import { CHROME_WEB_STORE_URL } from "./palette";

  const {
    store,
    onOpenUrl,
  }: {
    store: BrowserStore;
    onOpenUrl: (url: string) => void;
  } = $props();

  let installInput = $state("");
  let installing = $state(false);

  async function handleInstall(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const raw = installInput.trim();
    if (!raw || installing) return;
    installing = true;
    try {
      const res = await store.installByIdOrUrl(raw);
      if (res.ok) installInput = "";
    } finally {
      installing = false;
    }
  }
</script>

<div class="flex min-w-0 flex-1 items-center gap-2" data-embedded-surface>
  <span class="shrink-0 text-xs font-semibold tracking-tight text-foreground">Extensions</span>

  <button
    type="button"
    tabindex={-1}
    data-action="load-unpacked-extension"
    class="flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border bg-secondary px-2.5 text-xs font-medium text-secondary-foreground transition-colors hover:bg-accent"
    onclick={() => void store.loadUnpacked()}
  >
    <FolderPlus class="size-3.5" />
    <span>Load unpacked</span>
  </button>

  <button
    type="button"
    tabindex={-1}
    class="flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    onclick={() => onOpenUrl(CHROME_WEB_STORE_URL)}
  >
    <Store class="size-3.5" />
    <span>Web Store</span>
  </button>

  <form class="ml-auto flex min-w-0 max-w-sm flex-1 items-center gap-1.5" onsubmit={handleInstall}>
    <input
      bind:value={installInput}
      type="text"
      spellcheck="false"
      placeholder="Install by Web Store URL or extension ID"
      class="h-7 min-w-0 flex-1 rounded-md border border-border bg-muted/50 px-2.5 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring focus:bg-background"
    />
    <button
      type="submit"
      disabled={installing || !installInput.trim()}
      class="h-7 shrink-0 rounded-md border border-border px-2.5 text-xs text-foreground transition-colors hover:bg-accent disabled:opacity-40"
    >
      {installing ? "Installing..." : "Install"}
    </button>
  </form>
</div>
