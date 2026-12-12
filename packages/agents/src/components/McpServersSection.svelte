<script lang="ts">
  import { Badge, Button, Icon, cn } from "@context/ui";
  import type { EnvironmentId, McpServerConfig } from "@t3tools/contracts";

  import { copy, plain } from "../lib/copy";
  import { setupErrorText } from "../lib/providerSetup";
  import { environmentMcpServers, removeMcpServer, upsertMcpServer } from "../lib/t3Providers";
  import Text from "./Text.svelte";

  const {
    environmentId,
    machineLabel,
  }: {
    environmentId: EnvironmentId;
    machineLabel: string;
  } = $props();

  const NAME_RE = /^[a-z][a-z0-9_-]{0,47}$/;
  const RESERVED = new Set(["t3-code", "t3-code-direct"]);

  let adding = $state(false);
  let busyKey = $state<string | null>(null);
  let errorText = $state<string | null>(null);
  let nameInput = $state("");
  let transportType = $state<"stdio" | "http">("stdio");
  let commandInput = $state("");
  let argsInput = $state("");
  let urlInput = $state("");

  const servers = $derived(environmentMcpServers(environmentId));

  function resetForm(): void {
    adding = false;
    errorText = null;
    nameInput = "";
    transportType = "stdio";
    commandInput = "";
    argsInput = "";
    urlInput = "";
  }

  function transportSummary(config: McpServerConfig): string {
    if (config.transport.type === "http") return config.transport.url;
    const args = config.transport.args.length > 0 ? ` ${config.transport.args.join(" ")}` : "";
    return `${config.transport.command}${args}`;
  }

  async function toggleEnabled(name: string, config: McpServerConfig): Promise<void> {
    if (busyKey) return;
    busyKey = name;
    errorText = null;
    try {
      await upsertMcpServer(environmentId, name, { ...config, enabled: !config.enabled });
    } catch (cause: unknown) {
      errorText = setupErrorText(cause);
    } finally {
      busyKey = null;
    }
  }

  async function handleRemove(name: string): Promise<void> {
    if (busyKey) return;
    busyKey = name;
    errorText = null;
    try {
      await removeMcpServer(environmentId, name);
    } catch (cause: unknown) {
      errorText = setupErrorText(cause);
    } finally {
      busyKey = null;
    }
  }

  async function handleSave(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    if (busyKey) return;
    const name = nameInput.trim();
    if (!NAME_RE.test(name)) {
      errorText = plain(copy("agents.settings.mcp_invalid_name"));
      return;
    }
    if (RESERVED.has(name)) {
      errorText = plain(copy("agents.settings.mcp_reserved_name"));
      return;
    }
    const config: McpServerConfig | null =
      transportType === "stdio"
        ? commandInput.trim()
          ? {
              enabled: true,
              transport: {
                type: "stdio",
                command: commandInput.trim(),
                args: argsInput.trim() ? argsInput.trim().split(/\s+/) : [],
                env: [],
              },
            }
          : null
        : urlInput.trim()
          ? {
              enabled: true,
              transport: {
                type: "http",
                url: urlInput.trim(),
                headers: [],
              },
            }
          : null;
    if (!config) {
      errorText = plain(copy("agents.settings.mcp_missing_target"));
      return;
    }

    busyKey = "__add__";
    errorText = null;
    try {
      await upsertMcpServer(environmentId, name, config);
      resetForm();
    } catch (cause: unknown) {
      errorText = setupErrorText(cause);
    } finally {
      busyKey = null;
    }
  }
</script>

<section class="flex flex-col gap-2" aria-label={plain(copy("agents.settings.mcp_on", { machine: machineLabel }))}>
  <div class="flex items-center justify-between gap-2">
    <div class="flex min-w-0 flex-col gap-0.5">
      <span class="text-3xs font-medium tracking-wider text-muted-foreground uppercase">
        <Text text={copy("agents.settings.mcp_on", { machine: machineLabel })} />
      </span>
      <span class="text-2xs text-muted-foreground">
        <Text text={copy("agents.settings.mcp_help")} />
      </span>
    </div>
    {#if !adding}
      <Button size="sm" variant="outline" tabindex={-1} onclick={() => (adding = true)}>
        <Icon name="plus" class="size-3.5" />
        <Text text={copy("agents.settings.mcp_add")} />
      </Button>
    {/if}
  </div>

  {#if errorText}
    <p
      role="alert"
      class="rounded-control border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-2xs text-destructive"
    >
      {errorText}
    </p>
  {/if}

  {#if adding}
    <form class="flex flex-col gap-2.5 rounded-panel border bg-card p-3" onsubmit={(e) => void handleSave(e)}>
      <div class="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <label class="flex flex-col gap-1">
          <span class="text-2xs font-medium text-muted-foreground">
            <Text text={copy("agents.settings.mcp_name_label")} />
          </span>
          <input
            type="text"
            bind:value={nameInput}
            placeholder={plain(copy("agents.settings.mcp_name_placeholder"))}
            class="h-7 rounded-control border bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
          />
        </label>
        <div class="flex flex-col gap-1">
          <span class="text-2xs font-medium text-muted-foreground">
            <Text text={copy("agents.settings.mcp_transport_label")} />
          </span>
          <div class="flex items-center gap-1">
            {#each ["stdio", "http"] as const as kind (kind)}
              <Button
                type="button"
                size="sm"
                variant={transportType === kind ? "secondary" : "outline"}
                tabindex={-1}
                class={cn("h-7 px-2.5 text-2xs", transportType === kind && "border-foreground/35")}
                onclick={() => (transportType = kind)}
              >
                {kind}
              </Button>
            {/each}
          </div>
        </div>
      </div>

      {#if transportType === "stdio"}
        <label class="flex flex-col gap-1">
          <span class="text-2xs font-medium text-muted-foreground">
            <Text text={copy("agents.settings.mcp_command_label")} />
          </span>
          <input
            type="text"
            bind:value={commandInput}
            placeholder={plain(copy("agents.settings.mcp_command_placeholder"))}
            class="h-7 rounded-control border bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
          />
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-2xs font-medium text-muted-foreground">
            <Text text={copy("agents.settings.mcp_args_label")} />
          </span>
          <input
            type="text"
            bind:value={argsInput}
            class="h-7 rounded-control border bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
          />
        </label>
      {:else}
        <label class="flex flex-col gap-1">
          <span class="text-2xs font-medium text-muted-foreground">
            <Text text={copy("agents.settings.mcp_url_label")} />
          </span>
          <input
            type="url"
            bind:value={urlInput}
            placeholder={plain(copy("agents.settings.mcp_url_placeholder"))}
            class="h-7 rounded-control border bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
          />
        </label>
      {/if}

      <div class="flex items-center justify-end gap-1.5 pt-0.5">
        <Button type="button" size="sm" variant="ghost" tabindex={-1} disabled={busyKey !== null} onclick={resetForm}>
          <Text text={copy("agents.settings.mcp_cancel")} />
        </Button>
        <Button type="submit" size="sm" variant="default" tabindex={-1} disabled={busyKey !== null}>
          <Text text={copy("agents.settings.mcp_save")} />
        </Button>
      </div>
    </form>
  {/if}

  {#if servers.length === 0}
    <p class="text-xs text-muted-foreground">
      <Text text={copy("agents.settings.mcp_empty", { machine: machineLabel })} />
    </p>
  {:else}
    <div class="flex flex-col gap-1.5">
      {#each servers as [name, config] (name)}
        <div class="flex items-center justify-between gap-3 rounded-panel border bg-card px-3 py-2">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <div class="flex min-w-0 items-center gap-1.5">
              <span
                class={cn("size-1.5 shrink-0 rounded-full", config.enabled ? "bg-success" : "bg-muted-foreground/35")}
              ></span>
              <span class="truncate text-xs font-medium text-foreground">{name}</span>
              <Badge variant="secondary" class="text-3xs text-muted-foreground">{config.transport.type}</Badge>
            </div>
            <span class="truncate text-2xs text-muted-foreground">{transportSummary(config)}</span>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <Button
              size="sm"
              variant={config.enabled ? "secondary" : "outline"}
              tabindex={-1}
              disabled={busyKey === name}
              class={cn("h-6 px-2 text-2xs", config.enabled && "border-foreground/35")}
              onclick={() => void toggleEnabled(name, config)}
            >
              <Text text={copy(config.enabled ? "agents.settings.mcp_enabled" : "agents.settings.mcp_disabled")} />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              tabindex={-1}
              disabled={busyKey === name}
              aria-label={plain(copy("agents.settings.mcp_remove"))}
              class="text-muted-foreground hover:text-destructive"
              onclick={() => void handleRemove(name)}
            >
              <Icon name="trash" class="size-3.5" />
            </Button>
          </div>
        </div>
      {/each}
    </div>
  {/if}
</section>
