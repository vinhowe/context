<script lang="ts">
  import { Button, Icon, Tooltip, cn, watch } from "@context/ui";
  import { handoffRequestTarget, type HandoffRequestItem } from "@t3tools/client-runtime/handoff-request";
  import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

  import { nav } from "../keys/nav.svelte";
  import { copy } from "../lib/copy";
  import type { RequestNavEntry } from "../lib/requestCards";
  import { cancelThreadHandoff, startThreadHandoff, threadHandoffOptions } from "../lib/t3Requests";
  import Text from "./Text.svelte";

  const {
    environmentId,
    item,
    cursor,
    active,
    onRegister,
  }: {
    environmentId: EnvironmentId;
    item: HandoffRequestItem;
    cursor: string | null;
    active: boolean;
    onRegister: (key: string, entries: readonly RequestNavEntry[]) => () => void;
  } = $props();

  let pickedTarget = $state<EnvironmentId | null>(null);
  let pickedProject = $state<ProjectId | null>(null);
  let submitting = $state(false);
  let error = $state<string | null>(null);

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

  const moveId = $derived(`handoff|${item.id}|move`);
  const cancelId = $derived(`handoff|${item.id}|cancel`);

  function targetEntryId(id: EnvironmentId) {
    return `handoff|${item.id}|target|${id}`;
  }

  function projectEntryId(id: ProjectId) {
    return `handoff|${item.id}|project|${id}`;
  }

  function cursorRing(id: string) {
    if (id !== cursor) return "";
    return cn("outline-2 outline-offset-2", active ? "outline-ring" : "outline-border");
  }

  async function moveThread() {
    if (!chosen || !canMove || submitting) return;
    submitting = true;
    error = null;
    try {
      await startThreadHandoff(environmentId, {
        threadId: item.threadId,
        targetEnvironmentId: chosen.environmentId,
        turnItemId: item.id,
        projectId: resolvedProjectId,
      });
    } catch (cause: unknown) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      submitting = false;
    }
  }

  async function decline() {
    if (submitting) return;
    submitting = true;
    error = null;
    try {
      await cancelThreadHandoff(environmentId, item.threadId, item.id);
    } catch (cause: unknown) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      submitting = false;
    }
  }

  const navEntries = $derived<readonly RequestNavEntry[]>([
    ...options
      .filter((option) => option.reason === null || option.projectSelectionRequired)
      .map((option) => ({
        id: targetEntryId(option.environmentId),
        activate: () => {
          pickedTarget = option.environmentId;
          pickedProject = null;
        },
      })),
    ...(needsProject
      ? projectChoices.map((project) => ({
          id: projectEntryId(project.id),
          activate: () => {
            pickedProject = project.id;
          },
        }))
      : []),
    { id: moveId, activate: () => void moveThread() },
    { id: cancelId, activate: () => void decline() },
  ]);

  watch(
    () => navEntries,
    (entries) => onRegister(`handoff:${item.id}`, entries),
  );
</script>

<section
  class="overflow-hidden rounded-panel border border-warning/50 bg-warning/5"
  data-request-kind="handoff"
  data-request-id={item.id}
>
  <div
    class="flex h-7 items-center gap-1.5 border-b border-warning/30 px-3 text-3xs font-medium tracking-wider text-warning uppercase"
  >
    <Icon name="monitor" class="size-3.5" /><Text text={copy("agents.requests.handoff")} />
  </div>
  <div class="flex flex-col gap-2.5 px-3 py-2.5">
    <div class="flex flex-col gap-1">
      <p class="text-xs font-medium text-foreground"><Text text={copy("agents.requests.handoff_heading")} /></p>
      <p class="text-2xs text-muted-foreground"><Text text={copy("agents.requests.handoff_body")} /></p>
    </div>

    {#if query.status === "loading"}
      <p class="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <Icon name="loader" class="size-3 animate-spin motion-reduce:animate-none" />
        <Text text={copy("agents.requests.handoff_loading")} />
      </p>
    {:else if options.length === 0}
      <p class="text-2xs text-muted-foreground"><Text text={copy("agents.requests.handoff_none")} /></p>
    {:else}
      <div class="flex flex-wrap gap-1.5">
        {#each options as option (option.environmentId)}
          {@const selectable = option.reason === null || option.projectSelectionRequired === true}
          {@const entryId = targetEntryId(option.environmentId)}
          {@const isSelected = chosen?.environmentId === option.environmentId}
          <Tooltip label={option.reason ?? undefined} disabled={!option.reason} side="top">
            <Button
              size="sm"
              variant={isSelected ? "secondary" : "outline"}
              class={cn(isSelected && "border-foreground/40", cursorRing(entryId))}
              data-cursor={entryId === cursor || undefined}
              tabindex={-1}
              disabled={submitting || !selectable}
              onpointerdown={() => selectable && nav.point("requests", entryId)}
              onclick={() => {
                pickedTarget = option.environmentId;
                pickedProject = null;
              }}
            >
              {#if isSelected}<Icon name="check" />{/if}{option.label}
            </Button>
          </Tooltip>
        {/each}
      </div>
    {/if}

    {#if needsProject && projectChoices.length > 0}
      <div class="flex flex-col gap-1">
        <span class="text-3xs font-medium tracking-wider text-muted-foreground uppercase">
          <Text text={copy("agents.requests.handoff_project")} />
        </span>
        <div class="flex flex-wrap gap-1.5">
          {#each projectChoices as project (project.id)}
            {@const entryId = projectEntryId(project.id)}
            {@const isSelected = resolvedProjectId === project.id}
            <Button
              size="sm"
              variant={isSelected ? "secondary" : "outline"}
              class={cn(isSelected && "border-foreground/40", cursorRing(entryId))}
              data-cursor={entryId === cursor || undefined}
              tabindex={-1}
              disabled={submitting}
              onpointerdown={() => nav.point("requests", entryId)}
              onclick={() => (pickedProject = project.id)}
            >
              {#if isSelected}<Icon name="check" />{/if}{project.title}
            </Button>
          {/each}
        </div>
      </div>
    {/if}

    {#if error ?? query.error}
      <p role="alert" class="text-2xs text-destructive">{error ?? query.error}</p>
    {/if}

    <div class="flex items-center justify-end gap-1.5">
      <Button
        size="sm"
        variant="ghost"
        class={cursorRing(cancelId)}
        data-cursor={cancelId === cursor || undefined}
        tabindex={-1}
        disabled={submitting}
        onpointerdown={() => nav.point("requests", cancelId)}
        onclick={() => void decline()}
      >
        <Text text={copy("agents.requests.handoff_decline")} />
      </Button>
      <Button
        size="sm"
        variant="default"
        class={cursorRing(moveId)}
        data-cursor={moveId === cursor || undefined}
        tabindex={-1}
        disabled={submitting || !canMove}
        onpointerdown={() => nav.point("requests", moveId)}
        onclick={() => void moveThread()}
      >
        <Icon name="arrow-up-right" class="size-3" />
        <Text text={copy("agents.requests.handoff_move")} />
      </Button>
    </div>
  </div>
</section>
