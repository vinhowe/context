<script lang="ts">
  import { Button, Icon, cn, watch } from "@context/ui";
  import {
    secretRequestAnswerInput,
    secretRequestFailureMessage,
    secretRequestInputs,
    secretRequestLink,
    secretRequestPrivacyNote,
    secretRequestValue,
    type SecretRequestItem,
    type SecretRequestReply,
  } from "@t3tools/client-runtime/secret-request";
  import type { EnvironmentId } from "@t3tools/contracts";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import type { RequestNavEntry } from "../lib/requestCards";
  import { answerSecretRequest } from "../lib/t3Requests";
  import Text from "./Text.svelte";

  const {
    environmentId,
    item,
    cursor,
    active,
    onRegister,
  }: {
    environmentId: EnvironmentId;
    item: SecretRequestItem;
    cursor: string | null;
    active: boolean;
    onRegister: (key: string, entries: readonly RequestNavEntry[]) => () => void;
  } = $props();

  let values = $state<Readonly<Record<string, string>>>({});
  let revealed = $state<Readonly<Record<string, boolean>>>({});
  let submitting = $state(false);
  let error = $state<string | null>(null);
  const inputEls: Record<string, HTMLInputElement | undefined> = {};

  const inputs = $derived(secretRequestInputs(item));
  const link = $derived(secretRequestLink(item));
  const multiple = $derived(item.fields !== undefined);
  const canSave = $derived(secretRequestAnswerInput(item, { type: "save", values }) !== null);

  const saveId = $derived(`secret|${item.id}|save`);
  const declineId = $derived(`secret|${item.id}|decline`);

  function fieldEntryId(key: string) {
    return `secret|${item.id}|field|${key}`;
  }

  function cursorRing(id: string) {
    if (id !== cursor) return "";
    return cn("outline-2 outline-offset-2", active ? "outline-ring" : "outline-border");
  }

  async function submit(reply: SecretRequestReply) {
    const payload = secretRequestAnswerInput(item, reply);
    if (payload === null || submitting) return;
    submitting = true;
    error = null;
    const saved = values;
    values = {};
    try {
      await answerSecretRequest(environmentId, payload);
    } catch (cause: unknown) {
      values = saved;
      error = secretRequestFailureMessage(cause);
    } finally {
      submitting = false;
    }
  }

  function onInputKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      (event.currentTarget as HTMLInputElement).blur();
      nav.leaveEditor();
    } else if (event.key === "Enter" && canSave) {
      event.preventDefault();
      void submit({ type: "save", values });
    }
  }

  const navEntries = $derived<readonly RequestNavEntry[]>([
    ...inputs.map((field) => ({
      id: fieldEntryId(field.key),
      activate: () => inputEls[field.key]?.focus(),
    })),
    { id: saveId, activate: () => void submit({ type: "save", values }) },
    { id: declineId, activate: () => void submit({ type: "decline" }) },
  ]);

  watch(
    () => navEntries,
    (entries) => onRegister(`secret:${item.id}`, entries),
  );
</script>

<section
  class="overflow-hidden rounded-panel border border-warning/50 bg-warning/5"
  data-request-kind="secret"
  data-request-id={item.id}
>
  <div
    class="flex h-7 items-center gap-1.5 border-b border-warning/30 px-3 text-3xs font-medium tracking-wider text-warning uppercase"
  >
    <Icon name="lock" class="size-3.5" /><Text text={copy("agents.requests.secret")} />
  </div>
  <div class="flex flex-col gap-2.5 px-3 py-2.5">
    <div class="flex flex-col gap-1">
      <p class="text-xs font-medium text-foreground">{item.label}</p>
      {#if item.reason.trim()}
        <p class="text-xs text-muted-foreground">{item.reason}</p>
      {/if}
    </div>

    {#if link}
      <div class="flex flex-wrap items-center gap-2">
        <a
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex h-6 items-center gap-1.5 rounded-control border bg-card px-2 text-2xs text-foreground hover:bg-muted"
        >
          <Text text={copy("agents.requests.open_link", { host: link.host })} />
          <Icon name="external-link" class="size-3" />
        </a>
        {#if item.url}
          <span class="truncate font-mono text-3xs text-muted-foreground">{item.url}</span>
        {/if}
      </div>
    {/if}

    <div class="flex flex-col gap-2">
      {#each inputs as field (field.key)}
        {@const entryId = fieldEntryId(field.key)}
        {@const isVisible = !field.secret || Boolean(revealed[field.key])}
        <div class="flex flex-col gap-1">
          {#if multiple}
            <label for={entryId} class="text-2xs font-medium text-muted-foreground">{field.label}</label>
          {/if}
          <div class="flex items-center gap-1.5">
            <input
              id={entryId}
              bind:this={inputEls[field.key]}
              type={isVisible ? "text" : "password"}
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              spellcheck={false}
              disabled={submitting}
              placeholder={field.placeholder}
              value={secretRequestValue(values, field.key)}
              data-cursor={entryId === cursor || undefined}
              class={cn(
                "h-7 min-w-0 flex-1 rounded-control border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-2 focus:outline-ring",
                cursorRing(entryId),
              )}
              onpointerdown={() => nav.point("requests", entryId)}
              oninput={(event) => {
                values = { ...values, [field.key]: event.currentTarget.value };
                error = null;
              }}
              onkeydown={onInputKeydown}
            />
            {#if field.secret}
              <Button
                size="sm"
                variant="outline"
                tabindex={-1}
                disabled={submitting}
                aria-label={plain(copy(isVisible ? "agents.requests.hide_secret" : "agents.requests.show_secret"))}
                onclick={() => (revealed = { ...revealed, [field.key]: !isVisible })}
              >
                <Icon name={isVisible ? "eye-off" : "eye"} class="size-3.5" />
              </Button>
            {/if}
          </div>
        </div>
      {/each}
    </div>

    {#if error}
      <p role="alert" class="text-2xs text-destructive">{error}</p>
    {/if}

    <div class="flex flex-wrap items-center justify-between gap-2">
      <p class="flex items-center gap-1.5 text-2xs text-muted-foreground">
        <Icon name="key" class="size-3 shrink-0" />
        <span>{secretRequestPrivacyNote(item)}</span>
      </p>
      <div class="flex items-center gap-1.5">
        <Button
          size="sm"
          variant="ghost"
          class={cursorRing(declineId)}
          data-cursor={declineId === cursor || undefined}
          tabindex={-1}
          disabled={submitting}
          onpointerdown={() => nav.point("requests", declineId)}
          onclick={() => void submit({ type: "decline" })}
        >
          <Text text={copy("agents.requests.decline")} />
        </Button>
        <Button
          size="sm"
          variant="default"
          class={cursorRing(saveId)}
          data-cursor={saveId === cursor || undefined}
          tabindex={-1}
          disabled={submitting || !canSave}
          onpointerdown={() => nav.point("requests", saveId)}
          onclick={() => void submit({ type: "save", values })}
        >
          <Icon name="lock" class="size-3" />
          <Text text={copy("agents.requests.save_secret")} />
        </Button>
      </div>
    </div>
  </div>
</section>
