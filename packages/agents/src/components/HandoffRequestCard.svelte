<script lang="ts">
  import { Icon } from "@context/ui";
  import { handoffRequestTarget, type HandoffRequestItem } from "@t3tools/client-runtime/handoff-request";
  import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

  import { copy } from "../lib/copy";
  import {
    pillNavEntries,
    runRequestSubmit,
    type RequestOptionPill,
    type RequestSubmitState,
  } from "../lib/requestCards";
  import { cancelThreadHandoff, startThreadHandoff, threadHandoffOptions } from "../lib/t3Requests";
  import RequestCard from "./RequestCard.svelte";
  import RequestOptionPills from "./RequestOptionPills.svelte";
  import Text from "./Text.svelte";

  const { environmentId, item }: { environmentId: EnvironmentId; item: HandoffRequestItem } = $props();

  let pickedTarget = $state<EnvironmentId | null>(null);
  let pickedProject = $state<ProjectId | null>(null);
  const status = $state<RequestSubmitState>({ submitting: false, error: null });

  const query = $derived(threadHandoffOptions(environmentId, item.threadId));
  const options = $derived(query.options);
  const chosen = $derived(handoffRequestTarget(options, pickedTarget ?? item.environmentId));
  const suggestedProject = $derived(chosen?.environmentId === item.environmentId ? item.projectId : undefined);
  const projectChoices = $derived(chosen?.projectChoices ?? []);
  const needsProject = $derived(suggestedProject === undefined && chosen?.projectSelectionRequired === true);
  const resolvedProjectId = $derived(
    needsProject ? (pickedProject ?? projectChoices[0]?.id) : (pickedProject ?? suggestedProject),
  );
  const canMove = $derived(chosen !== undefined && (!needsProject || resolvedProjectId !== undefined));

  function moveThread() {
    if (!chosen || !canMove) return;
    const targetEnvironmentId = chosen.environmentId;
    void runRequestSubmit(status, () =>
      startThreadHandoff(environmentId, {
        threadId: item.threadId,
        targetEnvironmentId,
        turnItemId: item.id,
        projectId: resolvedProjectId,
      }),
    );
  }

  function decline() {
    void runRequestSubmit(status, () => cancelThreadHandoff(environmentId, item.threadId, item.id));
  }

  const targetPills = $derived<readonly RequestOptionPill[]>(
    options.map((option) => ({
      key: option.environmentId,
      entryId: `handoff|${item.id}|target|${option.environmentId}`,
      label: option.label,
      selected: chosen?.environmentId === option.environmentId,
      disabled: !(option.reason === null || option.projectSelectionRequired === true),
      tooltip: option.reason ?? undefined,
      onSelect: () => {
        pickedTarget = option.environmentId;
        pickedProject = null;
      },
    })),
  );

  const projectPills = $derived<readonly RequestOptionPill[]>(
    projectChoices.map((project) => ({
      key: project.id,
      entryId: `handoff|${item.id}|project|${project.id}`,
      label: project.title,
      selected: resolvedProjectId === project.id,
      onSelect: () => (pickedProject = project.id),
    })),
  );
</script>

<RequestCard
  kind="handoff"
  requestId={item.id}
  icon="monitor"
  title={copy("agents.requests.handoff")}
  heading={copy("agents.requests.handoff_heading")}
  description={copy("agents.requests.handoff_body")}
  error={status.error ?? query.error}
  navKey={`handoff:${item.id}`}
  bodyNavEntries={[...pillNavEntries(targetPills), ...(needsProject ? pillNavEntries(projectPills) : [])]}
  actions={[
    {
      id: `handoff|${item.id}|cancel`,
      label: copy("agents.requests.handoff_decline"),
      variant: "ghost",
      disabled: status.submitting,
      onClick: decline,
    },
    {
      id: `handoff|${item.id}|move`,
      label: copy("agents.requests.handoff_move"),
      icon: "arrow-up-right",
      iconClass: "size-3",
      disabled: status.submitting || !canMove,
      onClick: moveThread,
    },
  ]}
>
  {#if query.status === "loading"}
    <p class="flex items-center gap-1.5 text-2xs text-muted-foreground">
      <Icon name="loader" class="size-3 animate-spin motion-reduce:animate-none" />
      <Text text={copy("agents.requests.handoff_loading")} />
    </p>
  {:else if options.length === 0}
    <p class="text-2xs text-muted-foreground"><Text text={copy("agents.requests.handoff_none")} /></p>
  {:else}
    <RequestOptionPills items={targetPills} disabled={status.submitting} />
  {/if}

  {#if needsProject && projectChoices.length > 0}
    <RequestOptionPills
      label={copy("agents.requests.handoff_project")}
      items={projectPills}
      disabled={status.submitting}
    />
  {/if}
</RequestCard>
