<script lang="ts">
  import { Badge, Icon, Tooltip, cn } from "@context/ui";
  import type { CheckpointRewindContext } from "../lib/checkpointRewind.svelte";
  import { copy, plain, variant } from "../lib/copy";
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

  /** Fetch omitted bodies immediately for visible messages, and on expand for collapsible blocks. */
  const fetchDetailNow = $derived(
    expanded || ((item.type === "user_message" || item.type === "assistant_message") && item.textOmitted === true),
  );
  const full = $derived(fetchDetailNow ? turnItemDetail(environmentId, item.threadId, item) : item);

  const omitted = $derived(plain(copy("agents.item.omitted")));
  const block = "group/work overflow-hidden rounded-panel border bg-card text-card-foreground";
  const summary =
    "flex h-7 cursor-default list-none items-center gap-2 px-2 text-xs select-none hover:bg-muted/50 [&::-webkit-details-marker]:hidden";
  const chevron = "size-3 shrink-0 text-muted-foreground transition-transform group-open/work:rotate-90";
  const pre = "max-h-80 overflow-auto border-t bg-muted/40 p-2.5 font-mono text-2xs/relaxed whitespace-pre-wrap";
  const note = "text-2xs text-muted-foreground";
  const empty = "border-t px-3 py-1.5 text-2xs text-muted-foreground";

  function splitPath(path: string) {
    const index = path.lastIndexOf("/");
    return index === -1 ? { dir: "", name: path } : { dir: path.slice(0, index + 1), name: path.slice(index + 1) };
  }
</script>

<!--
  The common item types get their own rendering; every other type (forks, handoffs, subagents,
  checkpoints, notices, types added upstream later) falls through to a one-line summary.
-->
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
  <details class={block} open={expanded} ontoggle={(event) => onToggle(event.currentTarget.open)}>
    <summary class={summary} tabindex="-1">
      <Icon name="chevron-right" class={chevron} />
      <Icon name="brain" class="size-3.5 text-muted-foreground" />
      <span class="text-muted-foreground">
        <Text text={variant("agents.item.thinking", item.streaming ? "streaming" : "done")} />
      </span>
    </summary>
    <Markdown
      source={item.text}
      {environmentId}
      {threadId}
      {workspaceRoot}
      class="border-t px-3 py-2 text-muted-foreground"
    />
  </details>
{:else if item.type === "command_execution"}
  {@const failed = item.status === "failed" || item.outputIndicatesFailure}
  <details
    class={cn(block, failed && "border-destructive/40")}
    open={expanded}
    ontoggle={(event) => onToggle(event.currentTarget.open)}
  >
    <summary class={summary} tabindex="-1">
      <Icon name="chevron-right" class={chevron} />
      <Icon name="terminal" class="size-3.5 text-muted-foreground" />
      <code class="min-w-0 flex-1 truncate font-mono text-2xs">{item.input.split("\n")[0]}</code>
      {#if item.status === "running"}
        <Badge variant="outline" class="animate-pulse motion-reduce:animate-none">
          <Text text={copy("agents.item.running")} />
        </Badge>
      {:else if item.exitCode !== undefined}
        <Badge variant={item.exitCode === 0 ? "secondary" : "destructive"}>
          <Text text={copy("agents.item.exit", { code: item.exitCode })} />
        </Badge>
      {:else}
        <Badge variant={failed ? "destructive" : "secondary"}>{item.status}</Badge>
      {/if}
    </summary>
    {#if item.input.includes("\n")}<pre class={pre}>{item.input}</pre>{/if}
    {#if full === undefined}
      <div class={empty}><Text text={copy("agents.item.loading_output")} /></div>
    {:else if full.type === "command_execution" && full.output}
      <pre class={pre}>{full.output}</pre>
    {:else if !item.input.includes("\n")}
      <div class={empty}><Text text={copy("agents.item.no_output")} /></div>
    {/if}
  </details>
{:else if item.type === "file_change"}
  {@const path = splitPath(item.fileName)}
  <details class={block} open={expanded} ontoggle={(event) => onToggle(event.currentTarget.open)}>
    <summary class={summary} tabindex="-1">
      <Icon name="chevron-right" class={chevron} />
      <Icon name="file-diff" class="size-3.5 text-muted-foreground" />
      <Tooltip label={item.fileName} side="top" align="start" class="min-w-0 flex-1">
        <code class="flex min-w-0 flex-1 font-mono text-2xs">
          <span class="truncate text-muted-foreground">{path.dir}</span><span class="shrink-0">{path.name}</span>
        </code>
      </Tooltip>
      {#if item.additions !== undefined}
        <span class="font-mono text-2xs text-success">+{item.additions}</span>
      {/if}
      {#if item.deletions !== undefined}
        <span class="font-mono text-2xs text-destructive">-{item.deletions}</span>
      {/if}
    </summary>
    {#if item.diffStr}
      <pre class={pre}>{#each item.diffStr.split("\n") as line, i (i)}<span
            class={cn(
              line.startsWith("+") && "bg-success/10 text-success",
              line.startsWith("-") && "bg-destructive/10 text-destructive",
              line.startsWith("@@") && "text-muted-foreground",
            )}>{`${line}\n`}</span
          >{/each}</pre>
    {:else}
      <div class={empty}><Text text={copy("agents.item.no_diff")} /></div>
    {/if}
  </details>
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
{:else if item.type === "approval_request"}
  <div class={cn(note, "flex flex-wrap items-center gap-2")}>
    <Text text={copy("agents.item.asked_approval", { kind: item.requestKind })} />
    {#if item.prompt}<span>{item.prompt}</span>{/if}
    <Badge variant="outline">{item.status}</Badge>
  </div>
{:else if item.type === "user_input_request"}
  {@const answerAttachments = resolvedQuestionAttachments(item.questionAnswer)}
  <div class="flex flex-col gap-1.5">
    <div class={cn(note, "flex flex-wrap items-center gap-2")}>
      <Text text={copy("agents.item.asked")} />
      {#each item.questions as question, index (index)}<span>{question.question}</span>{/each}
      <Badge variant="outline">{item.status}</Badge>
    </div>
    {#if answerAttachments.length > 0}
      <MessageAttachments attachments={answerAttachments} {environmentId} />
    {/if}
  </div>
{:else if item.type === "secret_request"}
  <div class={cn(note, "flex flex-wrap items-center gap-2")}>
    <Icon name="lock" class="size-3.5 shrink-0" />
    <span>{item.label}</span>
    <Badge variant="outline">{item.secretStatus}</Badge>
  </div>
{:else if item.type === "link_request"}
  <div class={cn(note, "flex flex-wrap items-center gap-2")}>
    <Icon name="link" class="size-3.5 shrink-0" />
    <span>{item.linkedLabel ?? item.url ?? item.reason}</span>
    <Badge variant="outline">{item.linkStatus}</Badge>
  </div>
{:else if item.type === "handoff_request"}
  <div class={cn(note, "flex flex-wrap items-center gap-2")}>
    <Icon name="monitor" class="size-3.5 shrink-0" />
    <Text text={copy("agents.requests.handoff")} />
    {#if item.acceptedLabel ?? item.label}<span>{item.acceptedLabel ?? item.label}</span>{/if}
    <Badge variant="outline">{item.handoffStatus}</Badge>
  </div>
{:else if item.type === "feedback_request"}
  <div class={cn(note, "flex flex-wrap items-center gap-2")}>
    <Icon name="message-square" class="size-3.5 shrink-0" />
    <span>{item.preview.subject}</span>
    <Badge variant="outline">{item.feedbackStatus}</Badge>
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
