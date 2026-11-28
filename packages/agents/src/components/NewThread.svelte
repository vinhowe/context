<script lang="ts">
  import type { ModelSelection, ProjectId, ProviderInstanceId, RuntimeMode } from "@t3tools/contracts";

  import Link2 from "@lucide/svelte/icons/link-2";

  import { Kbd } from "../lib/components/ui/kbd";
  import { nav } from "../keys/nav.svelte";
  import type { PickerItem } from "../keys/picker";
  import { openAddProject } from "../lib/addProject";
  import { loadChoice, loadMachine, loadRuntimeMode, saveChoice, saveMachine } from "../lib/choices";
  import { copy, plain, variant, type CopyRef } from "../lib/copy";
  import { desktopBridge } from "../lib/desktop";
  import {
    ACCESS,
    ADD,
    CONNECT,
    defaultModel,
    machineItems,
    modelItems,
    orderProjects,
    projectItems,
    providerItems,
    SCRATCH,
  } from "../lib/formItems";
  import { route } from "../lib/route.svelte";
  import { SshConnect } from "../lib/sshConnect.svelte";
  import {
    providers,
    scratchProject,
    serverConfig,
    shellView,
    startThread,
    type EnvironmentId,
    type ThreadId,
  } from "../lib/t3";
  import { machines } from "../lib/machines";
  import Composer from "./Composer.svelte";
  import FormRow from "./FormRow.svelte";
  import Text from "./Text.svelte";

  /** This app's own machine: the default, and where a forgotten machine's choice falls back. */
  const {
    localId,
    initialDraft = null,
    onThreadCreated,
  }: {
    localId: EnvironmentId;
    initialDraft?: { readonly text: string; readonly entryTitle?: string | undefined } | null | undefined;
    onThreadCreated?: ((environmentId: EnvironmentId, threadId: ThreadId) => void) | undefined;
  } = $props();

  const allMachines = $derived(machines());
  /** The machine asked for, kept even while a saved machine is still registering. */
  let machineId = $state<string | null>(loadMachine());
  const environmentId = $derived(allMachines.find((machine) => machine.id === machineId)?.id ?? localId);
  /** The machine row shows inside the desktop app, where SSH can add one, or with several. */
  const showMachines = $derived(desktopBridge !== undefined || allMachines.length > 1);
  const ssh = new SshConnect(selectMachine);

  const remembered = $derived(loadChoice(environmentId, localId));
  let projectId = $state("");
  let instanceId = $state("");
  let model = $state("");
  const initialMode = loadRuntimeMode();
  let runtimeMode = $state(
    initialMode !== undefined && ACCESS.some((entry) => entry.value === initialMode) ? initialMode : "full-access",
  );

  const shell = $derived(shellView(environmentId));
  const config = $derived(serverConfig(environmentId));
  const scratchRoot = $derived(config?.scratchWorkspaceRoot ?? null);
  const projects = $derived(orderProjects(shell, scratchRoot));
  /** A project just added, kept chosen until the server's list shows it. */
  let arriving = $state<string | null>(null);
  const available = $derived(providers(environmentId));
  const models = $derived(available.find((entry) => entry.instanceId === instanceId)?.models ?? []);

  // Fill each choice once its options arrive: the remembered one if it still exists, else the
  // first (or default) option. A choice that disappears falls back the same way.
  const projectValid = (id: string | undefined) =>
    id === SCRATCH ? scratchRoot !== null : projects.some((project) => project.id === id);
  $effect(() => {
    if (arriving !== null) {
      if (projects.some((project) => project.id === arriving)) arriving = null;
      return;
    }
    if (projectValid(projectId)) return;
    const saved = remembered.projectId;
    projectId = saved !== undefined && projectValid(saved) ? saved : (projects[0]?.id ?? (scratchRoot ? SCRATCH : ""));
  });
  $effect(() => {
    if (available.some((entry) => entry.instanceId === instanceId)) return;
    const saved = available.find((entry) => entry.instanceId === remembered.instanceId);
    instanceId = (saved ?? available[0])?.instanceId ?? "";
  });
  $effect(() => {
    if (models.some((entry) => entry.slug === model)) return;
    const saved = instanceId === remembered.instanceId && models.find((entry) => entry.slug === remembered.model);
    model = saved ? saved.slug : defaultModel(models);
  });
  $effect(() => {
    if (projectId && instanceId && model)
      saveChoice(environmentId, localId, { projectId, instanceId, model, runtimeMode });
  });

  interface Row {
    readonly id: string;
    readonly label: CopyRef;
    readonly key: string;
    readonly items: readonly PickerItem[];
    readonly value: string;
    readonly set: (value: string) => void;
  }

  const row = (spec: Omit<Row, "label">): Row => ({ ...spec, label: copy(`agents.form.${spec.id}`) });

  /** The form's rows, in screen order: what the cursor walks and the pickers fill. */
  const rows: readonly Row[] = $derived([
    ...(showMachines
      ? [
          row({
            id: "machine",
            key: "e",
            items: machineItems(allMachines, desktopBridge !== undefined),
            value: environmentId,
            set: chooseMachine,
          }),
        ]
      : []),
    row({ id: "project", key: "p", items: projectItems(projects, scratchRoot), value: projectId, set: chooseProject }),
    row({ id: "provider", key: "v", items: providerItems(available), value: instanceId, set: chooseProvider }),
    row({ id: "model", key: "m", items: modelItems(models), value: model, set: (value) => (model = value) }),
    row({ id: "access", key: "a", items: ACCESS, value: runtimeMode, set: (value) => (runtimeMode = value) }),
  ]);
  const cursor = $derived(nav.cursor("form"));
  const active = $derived(nav.isActive("form"));

  function chooseMachine(value: string) {
    if (value === CONNECT) connectMachine();
    else selectMachine(value);
  }

  function chooseProject(value: string) {
    if (value === ADD) addFolder();
    else projectId = value;
  }

  function chooseProvider(value: string) {
    if (value === instanceId) return;
    instanceId = value;
    // A new provider starts on its own default model.
    model = defaultModel(available.find((entry) => entry.instanceId === value)?.models ?? []);
  }

  /** What a row shows: the chosen item, or the host being connected on the machine row. */
  function chosen(row: Row) {
    if (row.id === "machine" && ssh.connecting) {
      return {
        label: copy("agents.form.connecting", { host: ssh.connecting }),
        detail: copy("agents.form.setting_up"),
      };
    }
    return row.items.find((item) => item.value === row.value);
  }

  /** Opens the row's picker; picking a value moves the cursor to the next row. */
  function pick(id: string | null) {
    const index = rows.findIndex((candidate) => candidate.id === id);
    const picked = rows[index];
    if (!picked) return;
    nav.point("form", picked.id);
    if (picked.items.length === 0) {
      nav.message = variant("agents.form.no_options", picked.id);
      return;
    }
    nav.openPicker({
      title: picked.label,
      items: picked.items,
      current: picked.value,
      onPick: (value) => {
        picked.set(value);
        const next = rows[index + 1];
        if (next && nav.picker === null) nav.point("form", next.id);
      },
    });
  }

  function selectMachine(id: string) {
    machineId = id;
    saveMachine(id);
  }

  function connectMachine() {
    nav.point("form", "machine");
    ssh.open(() => allMachines);
  }

  function addFolder() {
    nav.point("form", "project");
    openAddProject({
      environmentId,
      baseDirectory: config?.settings.addProjectBaseDirectory,
      projects: () => shell.projects,
      onProject: (id) => {
        arriving = id;
        projectId = id;
      },
      onFailed: () => (arriving = null),
    });
  }

  $effect(() =>
    nav.register("form", {
      ids: () => rows.map((candidate) => candidate.id),
      actions: {
        choose: (id) => pick(id),
        pickProject: () => pick("project"),
        pickProvider: () => pick("provider"),
        pickModel: () => pick("model"),
        pickAccess: () => pick("access"),
        addProject: () => addFolder(),
        pickMachine: () => (showMachines ? pick("machine") : connectMachine()),
      },
    }),
  );

  async function start(text: string) {
    if (!projectId || !instanceId || !model) throw new Error(plain(copy("agents.form.pick_first")));
    const modelSelection = { instanceId: instanceId as ProviderInstanceId, model } as ModelSelection;
    const project = projectId === SCRATCH ? await scratchProject(environmentId) : (projectId as ProjectId);
    const threadId = await startThread(environmentId, {
      projectId: project,
      modelSelection,
      runtimeMode: runtimeMode as RuntimeMode,
      text,
    });
    onThreadCreated?.(environmentId, threadId);
    nav.leaveEditor();
    nav.focus("transcript");
    route.openThread(environmentId, threadId);
  }
</script>

<header class="drag-region flex h-(--topbar-height) shrink-0 items-center gap-2.5 border-b px-4">
  <h1 class="text-xs font-semibold"><Text text={copy("agents.region.form")} /></h1>
</header>
<div
  class="flex min-h-0 flex-1 flex-col justify-end overflow-y-auto"
  role="group"
  aria-label={plain(copy("agents.region.form"))}
  data-active={active || undefined}
  onpointerdown={() => nav.focus("form")}
>
  <div class="mx-auto flex w-full max-w-3xl flex-col gap-3 px-6 py-5">
    {#if initialDraft?.entryTitle}
      <div class="flex items-center gap-2 rounded-control border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
        <Link2 class="size-3.5 shrink-0" />
        <span class="shrink-0"><Text text={copy("agents.form.linked_entry")} /></span>
        <span class="truncate font-medium text-foreground">{initialDraft.entryTitle}</span>
      </div>
    {/if}
    <div class="overflow-hidden rounded-panel border bg-card">
      {#each rows as formRow, index (formRow.id)}
        <FormRow
          id={formRow.id}
          label={formRow.label}
          chosen={chosen(formRow)}
          keyName={formRow.key}
          first={index === 0}
          cursor={formRow.id === cursor}
          {active}
          onpick={() => pick(formRow.id)}
        />
      {/each}
    </div>
    {#if available.length === 0}
      <p class="text-muted-foreground"><Text text={copy("agents.form.no_providers")} /></p>
    {/if}
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.6875rem] text-muted-foreground">
      <span class="flex items-center gap-1">
        {#if showMachines}<Kbd>e</Kbd>{/if}<Kbd>p</Kbd><Kbd>v</Kbd><Kbd>m</Kbd><Kbd>a</Kbd><Text
          text={copy("agents.picker.or")}
        /><Kbd>Enter</Kbd><Text text={copy("agents.form.hint_pick")} />
      </span>
      <span class="flex items-center gap-1"><Kbd>A</Kbd><Text text={copy("agents.form.hint_add")} /></span>
      <span class="flex items-center gap-1"><Kbd>i</Kbd><Text text={copy("agents.form.hint_write")} /></span>
    </div>
  </div>
</div>
{#key initialDraft?.text ?? ""}
  <Composer
    draftKey={initialDraft ? `seed:${initialDraft.entryTitle ?? "draft"}` : "new"}
    initialText={initialDraft?.text}
    placeholder={copy("agents.composer.first")}
    disabled={!projectId || !instanceId || !model}
    onSend={start}
  />
{/key}
