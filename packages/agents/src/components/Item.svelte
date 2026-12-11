<script lang="ts">
  import { Badge, Icon, Tooltip, cn, type IconName } from "@context/ui";

  import type { CheckpointRewindContext } from "../lib/checkpointRewind.svelte";
  import { copy, plain, variant, type Text as Shown } from "../lib/copy";
  import { resolveMessageText } from "../lib/itemDetail";
  import type { ProposedPlanActionContext } from "../lib/proposedPlan.svelte";
  import { resolvedQuestionAttachments } from "../lib/requestCards";
  import { turnItemDetail, type EnvironmentId, type ThreadId, type TranscriptItem } from "../lib/t3";
  import CheckpointItem from "./CheckpointItem.svelte";
  import DynamicToolItem from "./DynamicToolItem.svelte";
  import Markdown from "./Markdown.svelte";
  import MessageAttachments from "./MessageAttachments.svelte";
  import ProposedPlanItem from "./ProposedPlanItem.svelte";
  import Text from "./Text.svelte";
  import WorkBlock from "./WorkBlock.svelte";

  const {
    item,
    visibility = "local",
    environmentId,
    threadId,
    workspaceRoot = null,
    expanded,
    onToggle,
    rewind,
    planAction,
  }: {
    item: TranscriptItem["item"];
    visibility?: TranscriptItem["visibility"] | undefined;
    environmentId: EnvironmentId;
    threadId: ThreadId;
    workspaceRoot?: string | null | undefined;
    expanded: boolean;
    onToggle: (open: boolean) => void;
    rewind?: CheckpointRewindContext | undefined;
    planAction?: ProposedPlanActionContext | undefined;
  } = $props();

  const fetchDetailNow = $derived(
    expanded || ((item.type === "user_message" || item.type === "assistant_message") && item.textOmitted === true),
  );
  const full = $derived(fetchDetailNow ? turnItemDetail(environmentId, item.threadId, item) : item);

  const omitted = $derived(plain(copy("agents.item.omitted")));
  const pre = "max-h-80 overflow-auto border-t bg-muted/40 p-2.5 font-mono text-2xs/relaxed whitespace-pre-wrap";
  const note = "text-2xs text-muted-foreground";
  const empty = "border-t px-3 py-1.5 text-2xs text-muted-foreground";

  function splitPath(path: string) {
    const index = path.lastIndexOf("/");
    return index === -1 ? { dir: "", name: path } : { dir: path.slice(0, index + 1), name: path.slice(index + 1) };
  }

  interface RequestSummaryRow {
    readonly icon?: IconName;
    readonly prefix?: Shown;
    readonly texts: readonly string[];
    readonly badge: string;
  }

  const requestSummary = $derived.by<RequestSummaryRow | null>(() => {
    if (item.type === "approval_request") {
      return {
        prefix: copy("agents.item.asked_approval", { kind: item.requestKind }),
        texts: item.prompt ? [item.prompt] : [],
        badge: item.status,
      };
    }
    if (item.type === "user_input_request") {
      return {
        prefix: copy("agents.item.asked"),
        texts: item.questions.map((q) => q.question),
        badge: item.status,
      };
    }
    if (item.type === "secret_request") {
      return { icon: "lock", texts: [item.label], badge: item.secretStatus };
    }
    if (item.type === "link_request") {
      return { icon: "link", texts: [item.linkedLabel ?? item.url ?? item.reason], badge: item.linkStatus };
    }
    if (item.type === "handoff_request") {
      const label = item.acceptedLabel ?? item.label;
      return {
        icon: "monitor",
        prefix: copy("agents.requests.handoff"),
        texts: label ? [label] : [],
        badge: item.handoffStatus,
      };
    }
    if (item.type === "feedback_request") {
      return { icon: "message-square", texts: [item.preview.subject], badge: item.feedbackStatus };
    }
    return null;
  });
</script>

{#if item.type === "user_message"}
  {@const resolved = resolveMessageText(item, full)}
  <div class="max-w-[85%] self-end rounded-panel bg-muted px-3 py-2 text-body/relaxed">
    {#if resolved.status === "loading"}
      <div class={note}><Text text={copy("agents.item.loading_message")} /></div>
    {:else if resolved.status === "omitted"}
      <div class={note}>{omitted}</div>
    {:else if resolved.text.length > 0}
      <div class="whitespace-pre-wrap">{resolved.text}</div>
    {/if}
    {#if item.attachments.length > 0}
      <MessageAttachments attachments={item.attachments} {environmentId} />
    {/if}
  </div>
{:else if item.type === "assistant_message"}
  {@const resolved = resolveMessageText(item, full)}
  {#if resolved.status === "loading"}
    <div class={note}><Text text={copy("agents.item.loading_message")} /></div>
  {:else if resolved.status === "omitted"}
    <div class={note}>{omitted}</div>
  {:else}
    <Markdown source={resolved.text} {environmentId} {threadId} {workspaceRoot} streaming={item.streaming} />
  {/if}
  {#if item.attachments && item.attachments.length > 0}
    <MessageAttachments attachments={item.attachments} {environmentId} />
  {/if}
{:else if item.type === "reasoning"}
  {@const streaming = item.streaming}
  <WorkBlock icon="brain" {expanded} {onToggle}>
    {#snippet header()}
      <span class="text-muted-foreground">
        <Text text={variant("agents.item.thinking", streaming ? "streaming" : "done")} />
      </span>
    {/snippet}
    <Markdown
      source={item.text}
      {environmentId}
      {threadId}
      {workspaceRoot}
      class="border-t px-3 py-2 text-muted-foreground"
    />
  </WorkBlock>
{:else if item.type === "command_execution"}
  {@const cmd = item}
  {@const failed = cmd.status === "failed" || cmd.outputIndicatesFailure}
  <WorkBlock icon="terminal" {expanded} {failed} {onToggle}>
    {#snippet header()}
      <code class="min-w-0 flex-1 truncate font-mono text-2xs">{cmd.input.split("\n")[0]}</code>
      {#if cmd.status === "running"}
        <Badge variant="outline" class="animate-pulse motion-reduce:animate-none">
          <Text text={copy("agents.item.running")} />
        </Badge>
      {:else if cmd.exitCode !== undefined}
        <Badge variant={cmd.exitCode === 0 ? "secondary" : "destructive"}>
          <Text text={copy("agents.item.exit", { code: cmd.exitCode })} />
        </Badge>
      {:else}
        <Badge variant={failed ? "destructive" : "secondary"}>{cmd.status}</Badge>
      {/if}
    {/snippet}
    {#if cmd.input.includes("\n")}<pre class={pre}>{cmd.input}</pre>{/if}
    {#if full === undefined}
      <div class={empty}><Text text={copy("agents.item.loading_output")} /></div>
    {:else if full.type === "command_execution" && full.output}
      <pre class={pre}>{full.output}</pre>
    {:else if !cmd.input.includes("\n")}
      <div class={empty}><Text text={copy("agents.item.no_output")} /></div>
    {/if}
  </WorkBlock>
{:else if item.type === "file_change"}
  {@const change = item}
  {@const path = splitPath(change.fileName)}
  <WorkBlock icon="file-diff" {expanded} {onToggle}>
    {#snippet header()}
      <Tooltip label={change.fileName} side="top" align="start" class="min-w-0 flex-1">
        <code class="flex min-w-0 flex-1 font-mono text-2xs">
          <span class="truncate text-muted-foreground">{path.dir}</span><span class="shrink-0">{path.name}</span>
        </code>
      </Tooltip>
      {#if change.additions !== undefined}
        <span class="font-mono text-2xs text-success">+{change.additions}</span>
      {/if}
      {#if change.deletions !== undefined}
        <span class="font-mono text-2xs text-destructive">-{change.deletions}</span>
      {/if}
    {/snippet}
    {#if change.diffStr}
      <pre class={pre}>{#each change.diffStr.split("\n") as line, i (i)}<span
            class={cn(
              line.startsWith("+") && "bg-success/10 text-success",
              line.startsWith("-") && "bg-destructive/10 text-destructive",
              line.startsWith("@@") && "text-muted-foreground",
            )}>{`${line}\n`}</span
          >{/each}</pre>
    {:else}
      <div class={empty}><Text text={copy("agents.item.no_diff")} /></div>
    {/if}
  </WorkBlock>
{:else if item.type === "dynamic_tool"}
  <DynamicToolItem {item} {full} {environmentId} {threadId} {workspaceRoot} {expanded} {onToggle} />
{:else if item.type === "proposed_plan"}
  <ProposedPlanItem {item} {visibility} {environmentId} {threadId} {workspaceRoot} {planAction} />
{:else if item.type === "todo_list"}
  <ul class="flex flex-col gap-1 rounded-panel border bg-card px-3 py-2 text-xs">
    {#each item.steps as step (step.id)}
      <li class="flex items-start gap-2">
        <span
          class={cn(
            "mt-1 size-2 shrink-0 border",
            step.status === "completed" && "border-foreground bg-foreground",
            step.status === "running" && "animate-pulse motion-reduce:animate-none border-info bg-info",
          )}
        ></span>
        <span
          class={cn(
            step.status === "completed" && "text-muted-foreground line-through",
            step.status === "running" && "font-medium",
          )}
        >
          {step.text}
        </span>
      </li>
    {/each}
  </ul>
{:else if requestSummary}
  {@const answerAttachments =
    item.type === "user_input_request" ? resolvedQuestionAttachments(item.questionAnswer) : []}
  <div class={answerAttachments.length > 0 ? "flex flex-col gap-1.5" : undefined}>
    <div class={cn(note, "flex flex-wrap items-center gap-2")}>
      {#if requestSummary.icon}<Icon name={requestSummary.icon} class="size-3.5 shrink-0" />{/if}
      {#if requestSummary.prefix}<Text text={requestSummary.prefix} />{/if}
      {#each requestSummary.texts as text, index (index)}<span>{text}</span>{/each}
      <Badge variant="outline">{requestSummary.badge}</Badge>
    </div>
    {#if answerAttachments.length > 0}
      <MessageAttachments attachments={answerAttachments} {environmentId} />
    {/if}
  </div>
{:else if item.type === "checkpoint"}
  <CheckpointItem {item} {visibility} {expanded} {onToggle} {rewind} />
{:else if item.type === "error"}
  <div
    class="flex items-start gap-2 rounded-panel border border-destructive/40 bg-destructive/5 px-3 py-2 text-destructive"
  >
    <Icon name="circle-alert" class="mt-0.5 size-3.5 shrink-0" />{item.failure.message}
  </div>
{:else if item.type === "system_notice" || item.type === "run_interrupt_request" || item.type === "run_interrupt_result"}
  <div class={note}>{item.message}</div>
{:else if item.type === "file_search" || item.type === "web_search"}
  <div class={note}>{item.title ?? item.type.replace("_", " ")}</div>
{:else}
  <div class={note}>{item.title ?? item.type.replaceAll("_", " ")}</div>
{/if}
