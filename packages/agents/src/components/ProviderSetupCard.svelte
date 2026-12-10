<script lang="ts">
  import { Badge, Button, Icon, cn } from "@context/ui";
  import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import {
    installActionKind,
    installStatusText,
    isAuthActive,
    isInstallActive,
    providerStatusSummary,
    readBinaryPath,
    setupErrorText,
    type InstallActionKind,
    type ProviderStatusTone,
  } from "../lib/providerSetup";
  import {
    cancelProviderInstall,
    providerAuthState,
    providerInstallState,
    providerInstanceConfig,
    removeProviderInstallation,
    setProviderEnabled,
    startProviderInstall,
  } from "../lib/t3Providers";
  import ProviderAuthPanel from "./ProviderAuthPanel.svelte";
  import ProviderConfigPanel from "./ProviderConfigPanel.svelte";
  import Text from "./Text.svelte";

  const {
    environmentId,
    environmentLabel,
    provider,
    cursor = false,
    active = false,
    configOpen = false,
    onFocus,
    onToggleConfig,
  }: {
    environmentId: EnvironmentId;
    environmentLabel: string;
    provider: ServerProvider;
    cursor?: boolean | undefined;
    active?: boolean | undefined;
    configOpen?: boolean | undefined;
    onFocus: () => void;
    onToggleConfig: () => void;
  } = $props();

  let busy = $state(false);
  let error = $state<string | null>(null);

  const existingConfig = $derived(providerInstanceConfig(environmentId, provider.instanceId));
  const usesCustomBinary = $derived(Boolean(readBinaryPath(existingConfig?.config)));
  const hasSetup = $derived(provider.setup !== undefined);
  const supportsInstall = $derived(Boolean(provider.setup?.canInstall));
  const installSub = $derived(
    supportsInstall ? providerInstallState(environmentId, provider.instanceId) : { data: null, error: null },
  );
  const authSub = $derived(
    hasSetup ? providerAuthState(environmentId, provider.instanceId) : { data: null, error: null },
  );
  const install = $derived(installSub.data);
  const auth = $derived(authSub.data);

  const status = $derived(providerStatusSummary(provider, install, auth));
  const installActive = $derived(isInstallActive(install));
  const authActive = $derived(isAuthActive(auth));
  const installAction = $derived(installActionKind(provider, install, usesCustomBinary));
  const installLabel = $derived(installStatusText(provider, install, usesCustomBinary));
  const providerName = $derived(provider.displayName ?? provider.instanceId);
  const showMessage = $derived(Boolean(provider.message && provider.enabled && provider.status !== "ready"));
  const showInstallRow = $derived(
    (provider.enabled && supportsInstall) || installActive || install?.canRemove === true,
  );
  const showAuthRow = $derived(
    (provider.enabled || authActive) && hasSetup && (provider.setup?.canAuthenticate !== false || auth !== null),
  );
  const hasBody = $derived(showMessage || showInstallRow || showAuthRow || configOpen || Boolean(error));

  const STATUS_CLASSES: Record<ProviderStatusTone, string> = {
    ready: "border-success/40 bg-success/10 text-success",
    warning: "border-warning/40 bg-warning/10 text-warning",
    error: "border-destructive/40 bg-destructive/10 text-destructive",
    muted: "border-border bg-muted text-muted-foreground",
  };

  const INSTALL_ACTION_COPY: Record<InstallActionKind, string> = {
    cancel: "agents.providers.install_cancel",
    install: "agents.providers.install_start",
    update: "agents.providers.install_update",
    reinstall: "agents.providers.install_reinstall",
    retry: "agents.providers.install_retry",
    install_managed: "agents.providers.install_managed",
  };

  async function runAction(task: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = true;
    error = null;
    try {
      await task();
    } catch (cause: unknown) {
      error = setupErrorText(cause);
    } finally {
      busy = false;
    }
  }

  function toggleEnabled(): void {
    void runAction(() => setProviderEnabled(environmentId, provider, !provider.enabled));
  }

  function runInstallAction(): void {
    if (installAction === "cancel") {
      const opId = install?.operationId;
      if (opId) void runAction(() => cancelProviderInstall(environmentId, provider.instanceId, opId));
      return;
    }
    void runAction(() => startProviderInstall(environmentId, provider.instanceId));
  }

  function askRemoveInstall(): void {
    nav.ask(
      copy("agents.providers.confirm_remove_runtime", { provider: providerName, machine: environmentLabel }),
      () => void runAction(() => removeProviderInstallation(environmentId, provider.instanceId)),
    );
  }
</script>

<section
  class={cn(
    "overflow-hidden rounded-panel border bg-card transition-colors",
    cursor && (active ? "outline-2 outline-offset-2 outline-ring" : "outline-2 outline-offset-2 outline-border"),
  )}
  data-nav-id={provider.instanceId}
  data-cursor={cursor || undefined}
  onpointerdown={onFocus}
>
  <div class={cn("flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5", hasBody && "border-b")}>
    <div class="flex min-w-0 items-center gap-2">
      <span class="truncate text-sm font-medium text-foreground">{providerName}</span>
      {#if provider.version}
        <span class="font-mono text-3xs text-muted-foreground">{provider.version}</span>
      {/if}
      <Badge variant="outline" class={cn("h-5 px-1.5 text-3xs font-medium", STATUS_CLASSES[status.tone])}>
        <Text text={status.label} />
      </Badge>
      {#if provider.models.length > 0}
        <span class="text-2xs text-muted-foreground tabular-nums">
          <Text text={copy("agents.form.model_count", { count: provider.models.length })} />
        </span>
      {/if}
    </div>

    <div class="flex items-center gap-1.5">
      <Button size="sm" variant="ghost" tabindex={-1} aria-expanded={configOpen} onclick={onToggleConfig}>
        <Icon name={configOpen ? "chevron-down" : "chevron-right"} class="size-3.5" />
        <Text text={copy("agents.providers.configure")} />
      </Button>
      <Button
        size="sm"
        variant={provider.enabled ? "outline" : "default"}
        tabindex={-1}
        disabled={busy || installActive || authActive}
        onclick={toggleEnabled}
      >
        <Text text={copy(provider.enabled ? "agents.providers.disable" : "agents.providers.enable")} />
      </Button>
    </div>
  </div>

  {#if hasBody}
    <div class="divide-y divide-border/60">
      {#if showMessage}
        <p class="px-3.5 py-2 text-2xs text-muted-foreground">{provider.message}</p>
      {/if}

      {#if showInstallRow}
        <div class="flex flex-col gap-2 px-3.5 py-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex min-w-0 flex-col gap-0.5">
              <span class="text-xs font-medium text-foreground"><Text text={copy("agents.providers.runtime")} /></span>
              <span class="text-2xs text-muted-foreground tabular-nums"><Text text={installLabel} /></span>
            </div>

            <div class="flex items-center gap-1.5">
              {#if install?.canRemove && !installActive}
                <Button
                  size="sm"
                  variant="ghost"
                  tabindex={-1}
                  aria-label={plain(copy("agents.providers.install_remove"))}
                  disabled={busy || authActive}
                  onclick={askRemoveInstall}
                >
                  <Icon name="trash" class="size-3.5" />
                </Button>
              {/if}
              {#if installAction}
                <Button
                  size="sm"
                  variant={installAction === "install" || installAction === "update" ? "default" : "outline"}
                  tabindex={-1}
                  disabled={busy || (authActive && installAction !== "cancel")}
                  onclick={runInstallAction}
                >
                  {#if installAction !== "cancel"}<Icon name="download" class="size-3.5" />{/if}
                  <Text text={copy(INSTALL_ACTION_COPY[installAction])} />
                </Button>
              {/if}
            </div>
          </div>

          {#if install?.phase === "downloading" && install.totalBytes !== null && install.totalBytes > 0}
            <progress
              aria-label={plain(copy("agents.providers.runtime"))}
              class="block h-1 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary"
              value={install.downloadedBytes}
              max={install.totalBytes}
            ></progress>
          {/if}

          {#if !installActive && install?.message}
            <p class="text-2xs text-muted-foreground">{install.message}</p>
          {/if}
          {#if installSub.error}
            <p role="alert" class="text-2xs text-destructive">{installSub.error}</p>
          {/if}
        </div>
      {/if}

      {#if showAuthRow}
        <ProviderAuthPanel {environmentId} {environmentLabel} {provider} {auth} authError={authSub.error} />
      {/if}

      {#if configOpen}
        <ProviderConfigPanel {environmentId} {provider} {existingConfig} />
      {/if}

      {#if error}
        <p role="alert" class="px-3.5 py-2 text-2xs text-destructive">{error}</p>
      {/if}
    </div>
  {/if}
</section>
