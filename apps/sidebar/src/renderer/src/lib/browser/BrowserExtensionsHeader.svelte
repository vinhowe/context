<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, cn } from "@context/ui";
  import { copyPlain, draftPlaceholder } from "../copy";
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
      const res = await store.runAction(store.api.extInstallId(raw));
      if (res.ok) installInput = "";
    } finally {
      installing = false;
    }
  }
</script>

<div class="flex min-w-0 flex-1 items-center gap-2 select-none" data-key-scope="shell">
  <span class="shrink-0 text-xs font-semibold tracking-tight text-foreground">
    <Copy id="browser.extensions.title" />
  </span>

  <div class="flex shrink-0 items-center gap-1.5" data-no-drag>
    <Button
      variant="secondary"
      size="default"
      tabindex={-1}
      data-action="load-unpacked-extension"
      onclick={() => void store.runAction(store.api.extLoadUnpacked(), true)}
    >
      <Icon name="folder-plus" />
      <Copy id="browser.extensions.load_unpacked" />
    </Button>

    <Button
      variant="outline"
      size="default"
      tabindex={-1}
      class="text-muted-foreground"
      onclick={() => onOpenUrl(CHROME_WEB_STORE_URL)}
    >
      <Icon name="store" />
      <Copy id="browser.extensions.web_store" />
    </Button>

    <Button
      variant="outline"
      size="default"
      tabindex={-1}
      class="text-muted-foreground"
      data-action="import-from-chrome"
      onclick={() => void store.api.openChromeImport()}
    >
      <Icon name="download" />
      <Copy id="browser.chrome_import.open" />
    </Button>
  </div>

  <form class="ml-auto flex min-w-0 max-w-sm flex-1 items-center gap-1.5" data-no-drag onsubmit={handleInstall}>
    <input
      bind:value={installInput}
      type="text"
      spellcheck="false"
      aria-label={copyPlain("browser.extensions.install_label")}
      placeholder={copyPlain("browser.extensions.install_placeholder")}
      class={cn(
        "h-7 min-w-0 flex-1 rounded-control border border-border bg-muted/40 px-2.5 text-xs text-foreground transition-colors outline-none placeholder:text-muted-foreground focus:border-ring focus:bg-background focus:ring-2 focus:ring-ring/30 dark:bg-input/30",
        draftPlaceholder("browser.extensions.install_placeholder"),
      )}
    />
    <Button variant="default" size="default" type="submit" disabled={installing || !installInput.trim()}>
      <Copy id={installing ? "browser.extensions.installing" : "browser.extensions.install"} />
    </Button>
  </form>
</div>
