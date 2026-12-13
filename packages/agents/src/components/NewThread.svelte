<script lang="ts">
  import { Button, Icon, Kbd, cn, watch } from "@context/ui";
  import type {
    ModelSelection,
    ProjectId,
    ProviderInstanceId,
    ProviderInteractionMode,
    ProviderOptionSelection,
    RuntimeMode,
  } from "@t3tools/contracts";

  import { nav } from "../keys/nav.svelte";
  import { openAddProject } from "../lib/addProject";
  import { loadChoice, loadMachine, loadRuntimeMode, saveChoice, saveMachine, type Choice } from "../lib/choices";
  import { copy, plain, variant } from "../lib/copy";
  import type { NewThreadChoice } from "../lib/public-contracts";
  import { desktopBridge } from "../lib/desktop";
  import {
    ADD,
    buildNewThreadRows,
    CONNECT,
    defaultModel,
    orderProjects,
    SCRATCH,
    SETUP,
    type FormRowSpec,
  } from "../lib/formItems";
  import {
    applyModelOptionChoice,
    formatModelOptionsSummary,
    isInteractionMode,
    isRuntimeMode,
    reconcileModelOptionsForModel,
    resolveCompatibleRuntimeMode,
    resolveModelOptionDescriptors,
  } from "../lib/modelOptions";
  import { route } from "../lib/route.svelte";
  import { SshConnect } from "../lib/sshConnect.svelte";
  import {
    providers,
    repoRefs,
    scratchProject,
    serverConfig,
    shellView,
    startThread,
    type ChatAttachment,
    type EnvironmentId,
    type ThreadId,
  } from "../lib/t3";
  import { machines } from "../lib/machines";
  import {
    buildWorkspaceStrategy,
    defaultWorkspaceMode,
    isWorkspaceMode,
    resolveDefaultBaseRef,
    worktreesStartFromOrigin,
    type WorkspaceMode,
  } from "../lib/worktreeForm";
  import Composer from "./Composer.svelte";
  import MainTopbar from "./MainTopbar.svelte";
  import Text from "./Text.svelte";

  /** This app's own machine: the default, and where a forgotten machine's choice falls back. */
  const {
    localId,
    initialDraft = null,
    defaultChoice = null,
    onChoiceCommitted,
    onThreadCreated,
  }: {
    localId: EnvironmentId;
    initialDraft?: { readonly text: string; readonly entryTitle?: string | undefined } | null | undefined;
    defaultChoice?: Partial<NewThreadChoice> | null | undefined;
    onChoiceCommitted?: ((choice: NewThreadChoice) => void) | undefined;
    onThreadCreated?: ((environmentId: EnvironmentId, threadId: ThreadId) => void) | undefined;
  } = $props();

  const allMachines = $derived(machines());
  /** Explicit machine picked in this form session; overrides task defaults and global memory. */
  let pickedMachineId = $state<string | null>(null);
  const machineId = $derived(pickedMachineId ?? defaultChoice?.environmentId ?? loadMachine());
  const environmentId = $derived(allMachines.find((machine) => machine.id === machineId)?.id ?? localId);
  /** The machine row shows inside the desktop app, where SSH can add one, or with several. */
  const showMachines = $derived(desktopBridge !== undefined || allMachines.length > 1);
  const ssh = new SshConnect(selectMachine);

  const remembered = $derived(loadChoice(environmentId, localId));
  const taskSeed = $derived(
    defaultChoice && (!defaultChoice.environmentId || defaultChoice.environmentId === environmentId)
      ? defaultChoice
      : null,
  );
  const seed = $derived<Partial<Choice>>(
    taskSeed
      ? {
          ...remembered,
          ...(taskSeed.projectId ? { projectId: taskSeed.projectId } : {}),
          ...(taskSeed.instanceId ? { instanceId: taskSeed.instanceId } : {}),
          ...(taskSeed.model ? { model: taskSeed.model } : {}),
          ...(taskSeed.modelOptions ? { modelOptions: taskSeed.modelOptions } : {}),
          ...(taskSeed.runtimeMode ? { runtimeMode: taskSeed.runtimeMode } : {}),
          ...(taskSeed.interactionMode ? { interactionMode: taskSeed.interactionMode } : {}),
          ...(taskSeed.workspaceMode ? { workspaceMode: taskSeed.workspaceMode } : {}),
          ...(taskSeed.baseRef ? { baseRef: taskSeed.baseRef } : {}),
        }
      : remembered,
  );
  let pickedProjectId = $state<string | null>(null);
  let workspaceMode = $state<WorkspaceMode>("local");
  let workspacePickedFor = $state<string | null>(null);
  let pickedInstanceId = $state<string | null>(null);
  let pickedModel = $state<string | null>(null);
  let pickedOptions = $state<readonly ProviderOptionSelection[] | undefined>(undefined);
  let pickedInteractionMode = $state<ProviderInteractionMode | null>(null);
  let pickedRuntimeMode = $state<RuntimeMode | null>(null);
  const initialMode = loadRuntimeMode();
  const runtimeMode = $derived<RuntimeMode>(
    pickedRuntimeMode ??
      (isRuntimeMode(seed.runtimeMode) ? seed.runtimeMode : isRuntimeMode(initialMode) ? initialMode : "full-access"),
  );

  const shell = $derived(shellView(environmentId));
  const config = $derived(serverConfig(environmentId));
  const scratchRoot = $derived(config?.scratchWorkspaceRoot ?? null);
  const projects = $derived(orderProjects(shell, scratchRoot));
  /** A project just added, kept chosen until the server's list shows it. */
  let arriving = $state<string | null>(null);
  const projectValid = (id: string | undefined) =>
    id === SCRATCH ? scratchRoot !== null : projects.some((project) => project.id === id);
  const projectId = $derived.by(() => {
    if (arriving !== null && pickedProjectId === arriving) return arriving;
    if (pickedProjectId !== null && projectValid(pickedProjectId)) return pickedProjectId;
    const saved = seed.projectId;
    return saved !== undefined && projectValid(saved) ? saved : (projects[0]?.id ?? (scratchRoot ? SCRATCH : ""));
  });
  const selectedProject = $derived(projects.find((project) => project.id === projectId));
  const composerWorkspaceRoot = $derived(
    projectId === SCRATCH ? scratchRoot : (selectedProject?.workspaceRoot ?? null),
  );
  const git = $derived(selectedProject ? repoRefs(environmentId, selectedProject.workspaceRoot) : null);
  const isGitProject = $derived(selectedProject !== undefined && git?.isRepo === true);
  const refs = $derived(git?.refs ?? []);
  let pickedBaseRef = $derived<string | null>(projectId ? null : null);
  const baseRef = $derived.by(() => {
    if (!isGitProject) return "";
    if (pickedBaseRef !== null && refs.some((ref) => ref.name === pickedBaseRef)) return pickedBaseRef;
    const saved = seed.baseRef;
    return saved !== undefined && refs.some((ref) => ref.name === saved) ? saved : resolveDefaultBaseRef(refs);
  });
  const startFromOrigin = $derived(worktreesStartFromOrigin(selectedProject, config));
  const available = $derived(providers(environmentId));
  const instanceId = $derived.by(() => {
    if (pickedInstanceId !== null && available.some((entry) => entry.instanceId === pickedInstanceId)) {
      return pickedInstanceId;
    }
    const saved = available.find((entry) => entry.instanceId === seed.instanceId);
    return (saved ?? available[0])?.instanceId ?? "";
  });
  const selectedProvider = $derived(available.find((entry) => entry.instanceId === instanceId));
  const models = $derived(selectedProvider?.models ?? []);
  const model = $derived.by(() => {
    if (pickedModel !== null && models.some((entry) => entry.slug === pickedModel)) return pickedModel;
    const saved = instanceId === seed.instanceId && models.find((entry) => entry.slug === seed.model);
    return saved ? saved.slug : defaultModel(models);
  });
  const selectedModel = $derived(models.find((entry) => entry.slug === model));
  const activeOptionSeed = $derived(
    pickedOptions ?? (instanceId === seed.instanceId && model === seed.model ? seed.modelOptions : undefined),
  );
  const optionDescriptors = $derived(resolveModelOptionDescriptors(selectedModel, activeOptionSeed));
  const resolvedOptions = $derived(reconcileModelOptionsForModel(selectedModel, activeOptionSeed));
  const effectiveRuntimeMode = $derived(resolveCompatibleRuntimeMode(runtimeMode, selectedProvider));
  const interactionMode = $derived<ProviderInteractionMode>(
    pickedInteractionMode ?? (isInteractionMode(seed.interactionMode) ? seed.interactionMode : "default"),
  );

  watch(
    () => projects,
    (list) => {
      if (arriving !== null && list.some((project) => project.id === arriving)) arriving = null;
    },
  );
  // invariant-ignore: no-unreasoned-effect -- resets workspaceMode to task/remembered default when machine or project defaults change
  $effect(() => {
    if (workspacePickedFor === environmentId) return;
    const saved = seed.workspaceMode;
    workspaceMode = isWorkspaceMode(saved) ? saved : defaultWorkspaceMode(selectedProject, config);
  });
  // invariant-ignore: no-unreasoned-effect -- persists standalone form selections to global localStorage when no task-scoped defaults are active
  $effect(() => {
    if (taskSeed) return;
    if (projectId && instanceId && model) {
      saveChoice(environmentId, localId, {
        projectId,
        instanceId,
        model,
        runtimeMode: effectiveRuntimeMode,
        interactionMode,
        ...(resolvedOptions ? { modelOptions: resolvedOptions } : {}),
        workspaceMode,
        ...(baseRef ? { baseRef } : {}),
      });
    }
  });

  const rows: readonly FormRowSpec[] = $derived(
    buildNewThreadRows({
      showMachines,
      canConnectSsh: desktopBridge !== undefined,
      machines: allMachines,
      environmentId,
      projects,
      scratchRoot,
      projectId,
      isGitProject,
      refs,
      workspaceMode,
      baseRef,
      providers: available,
      instanceId,
      models,
      model,
      optionDescriptors,
      runtimeMode: effectiveRuntimeMode,
      interactionMode,
      setters: {
        machine: chooseMachine,
        project: chooseProject,
        workspace: chooseWorkspace,
        branch: (value) => (pickedBaseRef = value),
        provider: chooseProvider,
        model: chooseModel,
        traits: chooseTraits,
        access: chooseAccess,
        mode: chooseMode,
      },
    }),
  );
  const cursor = $derived(nav.cursor("form"));
  const active = $derived(nav.isActive("form"));
  const needsBaseRef = $derived(isGitProject && workspaceMode === "worktree" && !baseRef);

  function chooseMachine(value: string) {
    if (value === CONNECT) connectMachine();
    else selectMachine(value);
  }

  function chooseProject(value: string) {
    if (value === ADD) addFolder();
    else {
      arriving = null;
      pickedProjectId = value;
    }
  }

  function chooseWorkspace(value: string) {
    if (!isWorkspaceMode(value)) return;
    workspacePickedFor = environmentId;
    workspaceMode = value;
  }

  function openProvidersSetup() {
    route.openProviders(environmentId);
    nav.focus("providers");
  }

  function chooseProvider(value: string) {
    if (value === SETUP) {
      openProvidersSetup();
      return;
    }
    if (value === instanceId) return;
    pickedInstanceId = value;
    const nextModels = available.find((entry) => entry.instanceId === value)?.models ?? [];
    const nextSlug = defaultModel(nextModels);
    pickedModel = nextSlug;
    pickedOptions = reconcileModelOptionsForModel(
      nextModels.find((entry) => entry.slug === nextSlug),
      undefined,
    );
  }

  function chooseModel(value: string) {
    pickedModel = value;
    pickedOptions = reconcileModelOptionsForModel(
      models.find((entry) => entry.slug === value),
      resolvedOptions,
    );
  }

  function chooseTraits(value: string) {
    const next = applyModelOptionChoice(optionDescriptors, value);
    if (next) pickedOptions = next;
  }

  function chooseAccess(value: string) {
    if (isRuntimeMode(value)) pickedRuntimeMode = value;
  }

  function chooseMode(value: string) {
    if (isInteractionMode(value)) pickedInteractionMode = value;
  }

  function chosen(row: FormRowSpec) {
    if (row.id === "machine" && ssh.connecting) {
      return {
        label: copy("agents.form.connecting", { host: ssh.connecting }),
        detail: copy("agents.form.setting_up"),
      };
    }
    if (row.id === "traits") {
      return { label: formatModelOptionsSummary(optionDescriptors) || copy("agents.form.traits") };
    }
    return row.items.find((item) => item.value === row.value);
  }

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
    pickedMachineId = id;
    pickedProjectId = null;
    pickedInstanceId = null;
    pickedModel = null;
    pickedOptions = undefined;
    pickedBaseRef = null;
    workspacePickedFor = null;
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
        pickedProjectId = id;
        arriving = projects.some((project) => project.id === id) ? null : id;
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
        pickWorkspace: () => pick("workspace"),
        pickBranch: () => pick("branch"),
        pickProvider: () => pick("provider"),
        pickModel: () => pick("model"),
        pickTraits: () => pick("traits"),
        pickAccess: () => pick("access"),
        pickMode: () => pick("mode"),
        addProject: () => addFolder(),
        pickMachine: () => (showMachines ? pick("machine") : connectMachine()),
        setupProviders: () => openProvidersSetup(),
      },
    }),
  );

  async function start(text: string, attachments: readonly ChatAttachment[]) {
    if (!projectId || !instanceId || !model || needsBaseRef) throw new Error(plain(copy("agents.form.pick_first")));
    const modelSelection: ModelSelection = {
      instanceId: instanceId as ProviderInstanceId,
      model,
      ...(resolvedOptions ? { options: resolvedOptions } : {}),
    };
    const project = projectId === SCRATCH ? await scratchProject(environmentId) : (projectId as ProjectId);
    const workspaceStrategy = buildWorkspaceStrategy({
      mode: workspaceMode,
      isRepo: isGitProject,
      baseRef,
      refs,
      startFromOrigin,
      hasPrimaryRemote: git?.hasPrimaryRemote ?? false,
    });
    const threadId = await startThread(environmentId, {
      projectId: project,
      modelSelection,
      runtimeMode: effectiveRuntimeMode,
      interactionMode,
      workspaceStrategy,
      text,
      attachments,
    });
    const storedChoice: Choice = {
      projectId,
      instanceId,
      model,
      runtimeMode: effectiveRuntimeMode,
      interactionMode,
      ...(resolvedOptions ? { modelOptions: resolvedOptions } : {}),
      workspaceMode,
      ...(baseRef ? { baseRef } : {}),
    };
    saveMachine(environmentId);
    saveChoice(environmentId, localId, storedChoice);
    onChoiceCommitted?.({ environmentId, ...storedChoice });
    onThreadCreated?.(environmentId, threadId);
    nav.leaveEditor();
    nav.focus("transcript");
    route.openThread(environmentId, threadId);
  }
</script>

<MainTopbar class="gap-2.5">
  <h1 class="truncate text-xs font-semibold"><Text text={copy("agents.region.form")} /></h1>
</MainTopbar>
<div
  class="flex min-h-0 flex-1 flex-col justify-end overflow-y-auto"
  role="group"
  aria-label={plain(copy("agents.region.form"))}
  data-active={active || undefined}
  onpointerdown={() => nav.focus("form")}
>
  <div class="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-3 px-4 py-4 sm:px-6 sm:py-5">
    {#if initialDraft?.entryTitle}
      <div class="flex items-center gap-2 rounded-control border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
        <Icon name="link" class="size-3.5 shrink-0" />
        <span class="shrink-0"><Text text={copy("agents.form.linked_entry")} /></span>
        <span class="truncate font-medium text-foreground">{initialDraft.entryTitle}</span>
      </div>
    {/if}
    <div class="overflow-hidden rounded-panel border bg-card">
      {#each rows as rowItem, index (rowItem.id)}
        {@const selected = chosen(rowItem)}
        {@const isCursor = rowItem.id === cursor}
        <button
          type="button"
          class={cn(
            "grid h-9 w-full grid-cols-[5rem_minmax(0,1fr)_auto] items-center gap-2 border-l-2 border-transparent pr-3 pl-3 text-left hover:bg-muted/40 sm:grid-cols-[6rem_minmax(0,1fr)_auto] sm:gap-3",
            index !== 0 && "border-t border-t-border",
            isCursor && "bg-muted/60",
            isCursor && (active ? "border-l-primary" : "border-l-muted-foreground/40"),
          )}
          tabindex={-1}
          data-nav-id={rowItem.id}
          data-cursor={isCursor || undefined}
          onclick={() => pick(rowItem.id)}
        >
          <span class="text-3xs font-medium tracking-wider text-muted-foreground uppercase">
            <Text text={rowItem.label} />
          </span>
          <span class="value flex min-w-0 items-baseline gap-2">
            <span class="truncate text-xs"><Text text={selected?.label ?? "-"} /></span>
            {#if selected?.detail}
              <span class="truncate text-2xs text-muted-foreground"><Text text={selected.detail} /></span>
            {/if}
          </span>
          <Kbd>{rowItem.key}</Kbd>
        </button>
      {/each}
    </div>
    {#if available.length === 0}
      <div class="flex flex-wrap items-center justify-between gap-2 rounded-control border bg-muted/30 px-3 py-2">
        <p class="text-xs text-muted-foreground"><Text text={copy("agents.form.no_providers")} /></p>
        <Button size="sm" variant="outline" tabindex={-1} onclick={openProvidersSetup}>
          <Icon name="settings" class="size-3.5" />
          <Text text={copy("agents.form.setup_providers")} />
          <Kbd>S</Kbd>
        </Button>
      </div>
    {/if}
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-muted-foreground">
      <span class="flex items-center gap-1">
        {#each rows as rowItem (rowItem.id)}<Kbd>{rowItem.key}</Kbd>{/each}<Text text={copy("agents.picker.or")} /><Kbd>
          Enter
        </Kbd><Text text={copy("agents.form.hint_pick")} />
      </span>
      <span class="flex items-center gap-1"><Kbd>A</Kbd><Text text={copy("agents.form.hint_add")} /></span>
      <span class="flex items-center gap-1"><Kbd>S</Kbd><Text text={copy("agents.form.hint_providers")} /></span>
      <span class="flex items-center gap-1"><Kbd>i</Kbd><Text text={copy("agents.form.hint_write")} /></span>
    </div>
  </div>
</div>
{#key initialDraft?.text ?? ""}
  <Composer
    {environmentId}
    workspaceRoot={composerWorkspaceRoot}
    provider={selectedProvider}
    draftKey={initialDraft ? `seed:${initialDraft.entryTitle ?? "draft"}` : "new"}
    initialText={initialDraft?.text}
    placeholder={copy("agents.composer.first")}
    disabled={!projectId || !instanceId || !model || needsBaseRef}
    onSend={start}
  />
{/key}
