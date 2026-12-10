<script lang="ts">
  import { Button, Icon, Kbd } from "@context/ui";
  import type { EnvironmentId } from "@t3tools/contracts";
  import { SvelteSet } from "svelte/reactivity";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import { desktopBridge } from "../lib/desktop";
  import { CONNECT, machineNote } from "../lib/formItems";
  import { connectionPhase, machines } from "../lib/machines";
  import { orderSetupProviders, setupErrorText } from "../lib/providerSetup";
  import { route } from "../lib/route.svelte";
  import { SshConnect } from "../lib/sshConnect.svelte";
  import { allProviders, refreshProviders, setProviderEnabled } from "../lib/t3Providers";
  import MainTopbar from "./MainTopbar.svelte";
  import ProviderSetupCard from "./ProviderSetupCard.svelte";
  import Text from "./Text.svelte";

  const {
    localId,
    initialEnvironmentId = null,
  }: {
    localId: EnvironmentId;
    initialEnvironmentId?: EnvironmentId | null | undefined;
  } = $props();

  const allMachines = $derived(machines());
  let pickedMachineId = $state<EnvironmentId | null>(null);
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

  const ssh = new SshConnect((id) => selectMachine(id as EnvironmentId));

  function selectMachine(id: EnvironmentId): void {
    pickedMachineId = id;
    route.openProviders(id);
  }

  function pickMachine(): void {
    const canConnect = desktopBridge !== undefined;
    if (!canConnect && allMachines.length <= 1) {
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
        ...(canConnect
          ? [{ value: CONNECT, label: copy("agents.form.connect_ssh"), detail: copy("agents.form.ssh_config") }]
          : []),
      ],
      onPick: (value) => {
        if (value === CONNECT) ssh.open(() => allMachines);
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
    <h1 class="truncate text-xs font-semibold"><Text text={copy("agents.region.providers")} /></h1>
    <span class="rounded-sm bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">{machineLabel}</span>
    {#if currentMachine && machineNote(currentMachine)}
      <span class="hidden truncate font-mono text-3xs text-muted-foreground sm:inline">
        {machineNote(currentMachine)}
      </span>
    {/if}
  </div>
  <div class="flex items-center gap-1.5">
    {#if desktopBridge !== undefined || allMachines.length > 1}
      <Button size="sm" variant="outline" tabindex={-1} onclick={pickMachine}>
        <Icon name="monitor" class="size-3.5" />
        <span>{ssh.connecting ? plain(copy("agents.form.connecting", { host: ssh.connecting })) : machineLabel}</span>
        <Kbd>e</Kbd>
      </Button>
    {/if}
    <Button size="sm" variant="ghost" tabindex={-1} disabled={refreshing} onclick={() => void refresh()}>
      <Icon name="refresh" class={refreshing ? "size-3.5 animate-spin motion-reduce:animate-none" : "size-3.5"} />
      <Text text={copy("agents.providers.refresh")} />
      <Kbd>r</Kbd>
    </Button>
  </div>
</MainTopbar>

<div
  bind:this={listEl}
  class="flex min-h-0 flex-1 flex-col overflow-y-auto"
  role="region"
  aria-label={plain(copy("agents.region.providers"))}
  data-active={active || undefined}
  onpointerdown={() => nav.focus("providers")}
>
  <div class="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-3 px-4 py-4 sm:px-6 sm:py-5">
    {#if phase !== "connected" && providers.length === 0}
      <p class="text-xs text-muted-foreground">
        <Text text={copy("agents.providers.machine_connecting", { machine: machineLabel, phase })} />
      </p>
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

    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-2xs text-muted-foreground">
      <span class="flex items-center gap-1"><Kbd>e</Kbd><Text text={copy("agents.providers.hint_machine")} /></span>
      <span class="flex items-center gap-1"><Kbd>t</Kbd><Text text={copy("agents.providers.hint_toggle")} /></span>
      <span class="flex items-center gap-1"><Kbd>c</Kbd><Text text={copy("agents.providers.hint_config")} /></span>
      <span class="flex items-center gap-1"><Kbd>r</Kbd><Text text={copy("agents.providers.hint_refresh")} /></span>
    </div>
  </div>
</div>
