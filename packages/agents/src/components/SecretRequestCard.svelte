<script lang="ts">
  import { Button, Icon, cn } from "@context/ui";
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
  import {
    isRequestCursor,
    onRequestInputKeydown,
    REQUEST_INPUT_CLASS,
    requestCursorRing,
    runRequestSubmit,
    type RequestSubmitState,
  } from "../lib/requestCards";
  import { answerSecretRequest } from "../lib/t3Requests";
  import RequestCard from "./RequestCard.svelte";
  import Text from "./Text.svelte";

  const { environmentId, item }: { environmentId: EnvironmentId; item: SecretRequestItem } = $props();

  let values = $state<Readonly<Record<string, string>>>({});
  let revealed = $state<Readonly<Record<string, boolean>>>({});
  const status = $state<RequestSubmitState>({ submitting: false, error: null });
  const inputEls: Record<string, HTMLInputElement | undefined> = {};

  const inputs = $derived(secretRequestInputs(item));
  const link = $derived(secretRequestLink(item));
  const canSave = $derived(secretRequestAnswerInput(item, { type: "save", values }) !== null);

  function submit(reply: SecretRequestReply) {
    const payload = secretRequestAnswerInput(item, reply);
    if (payload === null) return;
    const saved = values;
    values = {};
    void runRequestSubmit(status, () => answerSecretRequest(environmentId, payload), {
      formatError: secretRequestFailureMessage,
      onError: () => (values = saved),
    });
  }

  function onInputKeydown(event: KeyboardEvent) {
    onRequestInputKeydown(event, {
      canSubmit: canSave,
      onSubmit: () => submit({ type: "save", values }),
      onEscape: () => nav.leaveEditor(),
    });
  }
</script>

<RequestCard
  kind="secret"
  requestId={item.id}
  icon="lock"
  title={copy("agents.requests.secret")}
  heading={item.label}
  description={item.reason.trim() ? item.reason : null}
  descriptionClass="text-xs text-muted-foreground"
  error={status.error}
  navKey={`secret:${item.id}`}
  bodyNavEntries={inputs.map((field) => ({
    id: `secret|${item.id}|field|${field.key}`,
    activate: () => inputEls[field.key]?.focus(),
  }))}
  actions={[
    {
      id: `secret|${item.id}|decline`,
      label: copy("agents.requests.decline"),
      variant: "ghost",
      disabled: status.submitting,
      onClick: () => submit({ type: "decline" }),
    },
    {
      id: `secret|${item.id}|save`,
      label: copy("agents.requests.save_secret"),
      icon: "lock",
      iconClass: "size-3",
      disabled: status.submitting || !canSave,
      onClick: () => submit({ type: "save", values }),
    },
  ]}
>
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
      {#if item.url}<span class="truncate font-mono text-3xs text-muted-foreground">{item.url}</span>{/if}
    </div>
  {/if}

  <div class="flex flex-col gap-2">
    {#each inputs as field (field.key)}
      {@const entryId = `secret|${item.id}|field|${field.key}`}
      {@const isVisible = !field.secret || Boolean(revealed[field.key])}
      <div class="flex flex-col gap-1">
        {#if item.fields !== undefined}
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
            disabled={status.submitting}
            placeholder={field.placeholder}
            value={secretRequestValue(values, field.key)}
            data-cursor={isRequestCursor(entryId)}
            class={cn("min-w-0 flex-1", REQUEST_INPUT_CLASS, requestCursorRing(entryId))}
            onpointerdown={() => nav.point("requests", entryId)}
            oninput={(event) => {
              values = { ...values, [field.key]: event.currentTarget.value };
              status.error = null;
            }}
            onkeydown={onInputKeydown}
          />
          {#if field.secret}
            <Button
              size="sm"
              variant="outline"
              tabindex={-1}
              disabled={status.submitting}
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

  {#snippet footerNote()}
    <p class="flex items-center gap-1.5 text-2xs text-muted-foreground">
      <Icon name="key" class="size-3 shrink-0" />
      <span>{secretRequestPrivacyNote(item)}</span>
    </p>
  {/snippet}
</RequestCard>
