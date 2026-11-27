<script lang="ts">
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import KeyRound from "@lucide/svelte/icons/key-round";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import Server from "@lucide/svelte/icons/server";

  import { Button } from "../lib/components/ui/button";
  import { copy, plain } from "../lib/copy";
  import { DEFAULT_EMBEDDED_SERVER_URL, getServerConfig, pairServer, setServerConfig } from "../lib/serverConfig";
  import Text from "./Text.svelte";

  const {
    phase,
    connected = false,
    onExit,
    onDismiss,
  }: {
    phase: string;
    connected?: boolean | undefined;
    onExit?: (() => void) | undefined;
    onDismiss?: (() => void) | undefined;
  } = $props();

  let url = $state(getServerConfig()?.url ?? DEFAULT_EMBEDDED_SERVER_URL);
  let pairingToken = $state("");
  let busy = $state(false);
  let error = $state<string | null>(null);
  let saved = $state(false);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    error = null;
    saved = false;
    try {
      if (pairingToken.trim()) {
        await pairServer(url, pairingToken);
        pairingToken = "";
      } else {
        setServerConfig({ url });
      }
      saved = true;
      onDismiss?.();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      busy = false;
    }
  }
</script>

<div class="mx-auto flex w-full max-w-md flex-col gap-4 rounded-panel border bg-card p-5 text-card-foreground">
  <div class="flex items-center justify-between gap-2">
    <div class="flex items-center gap-2">
      <Server class="size-4 text-muted-foreground" />
      <h2 class="text-xs font-semibold"><Text text={copy("agents.server.title")} /></h2>
    </div>
    <span class="text-[0.6875rem] text-muted-foreground">{phase}</span>
  </div>
  <p class="text-xs text-muted-foreground">
    <Text text={copy("agents.server.subtitle")} />
  </p>
  <form class="flex flex-col gap-3" onsubmit={submit}>
    <label class="flex flex-col gap-1">
      <span class="text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase">
        <Text text={copy("agents.server.url_label")} />
      </span>
      <input
        type="url"
        bind:value={url}
        required
        placeholder={DEFAULT_EMBEDDED_SERVER_URL}
        class="h-8 rounded-control border bg-background px-2.5 font-mono text-xs text-foreground outline-none focus:border-ring focus:ring-2 focus:ring-ring/30 dark:bg-input/30"
      />
    </label>
    <label class="flex flex-col gap-1">
      <span
        class="flex items-center gap-1.5 text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase"
      >
        <KeyRound class="size-3" />
        <Text text={copy("agents.server.token_label")} />
      </span>
      <input
        type="password"
        bind:value={pairingToken}
        placeholder={plain(copy("agents.server.token_placeholder"))}
        class="h-8 rounded-control border bg-background px-2.5 font-mono text-xs text-foreground outline-none focus:border-ring focus:ring-2 focus:ring-ring/30 dark:bg-input/30"
      />
    </label>
    {#if error}
      <p class="text-xs text-destructive">{error}</p>
    {:else if saved}
      <p class="text-xs text-muted-foreground"><Text text={copy("agents.server.connecting")} /></p>
    {/if}
    <div class="flex items-center justify-between gap-2 pt-1">
      {#if !connected && onExit}
        <Button type="button" variant="ghost" size="sm" onclick={onExit}>
          <ArrowLeft />
          <Text text={copy("agents.keys.exit")} />
        </Button>
      {:else if onDismiss}
        <Button type="button" variant="ghost" size="sm" onclick={onDismiss}>
          <Text text={copy("agents.server.cancel")} />
        </Button>
      {:else}
        <span></span>
      {/if}
      <Button type="submit" size="sm" disabled={busy}>
        {#if busy}<LoaderCircle class="animate-spin" />{/if}
        <Text text={copy(pairingToken.trim() ? "agents.server.pair" : "agents.server.connect")} />
      </Button>
    </div>
  </form>
</div>
