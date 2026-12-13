<script lang="ts">
  import { Button, Icon, Kbd, cn } from "@context/ui";
  import type { EnvironmentId } from "@t3tools/contracts";
  import { SvelteSet } from "svelte/reactivity";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain, variant } from "../lib/copy";
  import { desktopBridge } from "../lib/desktop";
  import { CONNECT, machineNote } from "../lib/formItems";
  import { connectionPhase, machines, retryEnvironment } from "../lib/machines";
  import { notificationPrefs, type AgentNotificationScope } from "../lib/notificationPrefs.svelte";
  import { orderSetupProviders, setupErrorText } from "../lib/providerSetup";
  import { route } from "../lib/route.svelte";
  import { SshConnect } from "../lib/sshConnect.svelte";
  import { allProviders, refreshProviders, setProviderEnabled } from "../lib/t3Providers";
  import MainTopbar from "./MainTopbar.svelte";
  import McpServersSection from "./McpServersSection.svelte";
  import ProviderSetupCard from "./ProviderSetupCard.svelte";
  import Text from "./Text.svelte";

  const {
    localId,
    initialEnvironmentId = null,
  }: {
    localId: EnvironmentId;
    initialEnvironmentId?: EnvironmentId | null | undefined;
  } = $props();

  const NOTIFICATION_SCOPES: readonly AgentNotificationScope[] = ["current_task", "all", "off"];

  const allMachines = $derived(machines());
  let pickedMachineId = $derived<EnvironmentId | null>(initialEnvironmentId);
  let refreshing = $state(false);
  const expandedConfig = new SvelteSet<string>();
  let listEl: HTMLDivElement | undefined = $state();

  const environmentId = $derived.by<EnvironmentId>(() => {
    const requested = pickedMachineId ?? initialEnvironmentId;
    if (requested && allMachines.some((machine) => machine.id === requested)) return requested;
    return localId;
  });
  const currentMachine = $derived(allMachines.find((machine) => machine.id === environmentId));
  const machineLabel = $derived(currentMachine?.label ?? String(environmentId));
  const phase = $derived(connectionPhase(environmentId));
  const providers = $derived(orderSetupProviders(allProviders(environmentId)));
  const cursor = $derived(nav.cursor("providers"));
  const active = $derived(nav.isActive("providers"));
  const canConnectSsh = $derived(desktopBridge !== undefined);

  const ssh = new SshConnect((id) => selectMachine(id as EnvironmentId));

  function selectMachine(id: EnvironmentId): void {
    pickedMachineId = id;
    route.openProviders(id);
  }

  function connectSsh(): void {
    ssh.open(() => allMachines);
  }

  function pickMachine(): void {
    if (!canConnectSsh && allMachines.length <= 1) {
      nav.message = copy("agents.providers.single_machine");
      return;
    }
    nav.openPicker({
      title: copy("agents.form.machine"),
      current: environmentId,
      items: [
        ...allMachines.map((machine) => {
          const detail = machineNote(machine);
          return { value: machine.id, label: machine.label, ...(detail ? { detail } : {}) };
        }),
        ...(canConnectSsh
          ? [{ value: CONNECT, label: copy("agents.form.connect_ssh"), detail: copy("agents.form.ssh_config") }]
          : []),
      ],
      onPick: (value) => {
        if (value === CONNECT) connectSsh();
        else selectMachine(value as EnvironmentId);
      },
    });
  }

  async function refresh(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    try {
      await refreshProviders(environmentId);
      nav.message = copy("agents.providers.refreshed");
    } catch (cause: unknown) {
      nav.message = setupErrorText(cause);
    } finally {
      refreshing = false;
    }
  }

  function toggleConfig(instanceId: string | null): void {
    if (!instanceId) return;
    if (expandedConfig.has(instanceId)) expandedConfig.delete(instanceId);
    else expandedConfig.add(instanceId);
  }

  function toggleEnableById(instanceId: string | null): void {
    const provider = providers.find((entry) => entry.instanceId === instanceId);
    if (!provider) return;
    void setProviderEnabled(environmentId, provider, !provider.enabled).catch((cause: unknown) => {
      nav.message = setupErrorText(cause);
    });
  }

  function reveal(id: string): void {
    listEl?.querySelector(`[data-nav-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
  }

  // invariant-ignore: no-unreasoned-effect -- registers providers keyboard region with external nav store
  $effect(() =>
    nav.register("providers", {
      ids: () => providers.map((entry) => entry.instanceId),
      reveal,
      actions: {
        pickMachine: () => pickMachine(),
        refresh: () => void refresh(),
        toggleEnable: (id) => toggleEnableById(id),
        toggleConfig: (id) => toggleConfig(id),
        activate: (id) => toggleConfig(id),
      },
    }),
  );
</script>

<MainTopbar class="justify-between gap-2.5">
  <div class="flex min-w-0 items-center gap-2">
    <h1 class="truncate text-xs font-semibold"><Text text={copy("agents.settings.title")} /></h1>
    <span class="text-3xs text-muted-foreground"><Text text={copy("agents.settings.subtitle")} /></span>
  </div>
  <Button size="sm" variant="ghost" tabindex={-1} disabled={refreshing} onclick={() => void refresh()}>
    <Icon name="refresh" class={refreshing ? "size-3.5 animate-spin motion-reduce:animate-none" : "size-3.5"} />
    <Text text={copy("agents.providers.refresh")} />
    <Kbd>r</Kbd>
  </Button>
</MainTopbar>

<div
  bind:this={listEl}
  class="flex min-h-0 flex-1 flex-col overflow-y-auto"
  role="region"
  aria-label={plain(copy("agents.settings.title"))}
  data-active={active || undefined}
  onpointerdown={() => nav.focus("providers")}
>
  <div class="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-5 px-4 py-4 sm:px-6 sm:py-5">
    <section class="flex flex-col gap-2" aria-label={plain(copy("agents.settings.notifications"))}>
      <span class="text-3xs font-medium tracking-wider text-muted-foreground uppercase">
        <Text text={copy("agents.settings.notifications")} />
      </span>
      <div class="flex flex-wrap items-center justify-between gap-3 rounded-panel border bg-card px-3 py-2.5">
        <div class="flex min-w-0 flex-col gap-0.5">
          <span class="text-xs font-medium text-foreground">
            <Text text={copy("agents.settings.notifications_title")} />
          </span>
          <span class="text-2xs text-muted-foreground">
            <Text text={copy("agents.settings.notifications_help")} />
          </span>
        </div>
        <div
          class="flex shrink-0 items-center gap-1"
          role="radiogroup"
          aria-label={plain(copy("agents.settings.notifications_title"))}
        >
          {#each NOTIFICATION_SCOPES as scope (scope)}
            {@const chosen = notificationPrefs.scope === scope}
            <Button
              size="sm"
              variant={chosen ? "secondary" : "outline"}
              tabindex={-1}
              aria-pressed={chosen}
              class={cn("h-7 px-2.5 text-2xs", chosen && "border-foreground/35")}
              data-notification-scope={scope}
              onclick={() => notificationPrefs.setScope(scope)}
            >
              <Text text={variant("agents.settings.notifications_scope", scope)} />
            </Button>
          {/each}
        </div>
      </div>
    </section>

    <section class="flex flex-col gap-2" aria-label={plain(copy("agents.settings.machines"))}>
      <div class="flex items-center justify-between gap-2">
        <span class="text-3xs font-medium tracking-wider text-muted-foreground uppercase">
          <Text text={copy("agents.settings.machines")} />
        </span>
        <span class="flex items-center gap-1 text-3xs text-muted-foreground">
          <Kbd>e</Kbd>
          <Text text={copy("agents.providers.hint_machine")} />
        </span>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        {#each allMachines as machine (machine.id)}
          {@const selected = machine.id === environmentId}
          {@const note = machineNote(machine)}
          {@const machinePhase = connectionPhase(machine.id)}
          <Button
            size="sm"
            variant={selected ? "secondary" : "outline"}
            tabindex={-1}
            aria-pressed={selected}
            class={cn("h-auto gap-1.5 py-1", selected && "border-foreground/35")}
            onclick={() => selectMachine(machine.id)}
          >
            <span
              class={cn(
                "size-1.5 shrink-0 rounded-full",
                machinePhase === "connected" ? "bg-success" : "animate-pulse bg-warning motion-reduce:animate-none",
              )}
            ></span>
            <span>{machine.label}</span>
            {#if note}
              <span class="font-mono text-3xs text-muted-foreground">{note}</span>
            {/if}
          </Button>
        {/each}
        {#if canConnectSsh}
          <Button size="sm" variant="ghost" tabindex={-1} class="text-muted-foreground" onclick={connectSsh}>
            <Icon name="plus" class="size-3.5" />
            <span>
              {#if ssh.connecting}
                <Text text={copy("agents.form.connecting", { host: ssh.connecting })} />
              {:else}
                <Text text={copy("agents.form.connect_ssh")} />
              {/if}
            </span>
          </Button>
        {/if}
      </div>
    </section>

    <section class="flex flex-col gap-2.5" aria-label={plain(copy("agents.region.providers"))}>
      <div class="flex items-center justify-between gap-2">
        <span class="text-3xs font-medium tracking-wider text-muted-foreground uppercase">
          <Text text={copy("agents.settings.providers_on", { machine: machineLabel })} />
        </span>
      </div>

      {#if phase !== "connected" && providers.length === 0}
        <div class="flex flex-wrap items-center gap-2">
          <p class="text-xs text-muted-foreground">
            <Text text={copy("agents.providers.machine_connecting", { machine: machineLabel, phase })} />
          </p>
          <Button
            variant="outline"
            size="sm"
            tabindex={-1}
            class="h-6 px-2 text-2xs"
            onclick={() => void retryEnvironment(environmentId)}
          >
            <Icon name="rotate-cw" class="size-3" />
            <Text text={copy("agents.providers.auth_retry_connect")} />
          </Button>
        </div>
      {:else if providers.length === 0}
        <p class="text-xs text-muted-foreground">
          <Text text={copy("agents.providers.empty")} />
        </p>
      {:else}
        {#each providers as provider (provider.instanceId)}
          <ProviderSetupCard
            {environmentId}
            environmentLabel={machineLabel}
            {provider}
            cursor={provider.instanceId === cursor}
            {active}
            configOpen={expandedConfig.has(provider.instanceId)}
            onFocus={() => nav.point("providers", provider.instanceId)}
            onToggleConfig={() => toggleConfig(provider.instanceId)}
          />
        {/each}
      {/if}
    </section>

    <McpServersSection {environmentId} {machineLabel} />

    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-2xs text-muted-foreground">
      <span class="flex items-center gap-1"><Kbd>e</Kbd><Text text={copy("agents.providers.hint_machine")} /></span>
      <span class="flex items-center gap-1"><Kbd>t</Kbd><Text text={copy("agents.providers.hint_toggle")} /></span>
      <span class="flex items-center gap-1"><Kbd>c</Kbd><Text text={copy("agents.providers.hint_config")} /></span>
      <span class="flex items-center gap-1"><Kbd>r</Kbd><Text text={copy("agents.providers.hint_refresh")} /></span>
    </div>
  </div>
</div>
