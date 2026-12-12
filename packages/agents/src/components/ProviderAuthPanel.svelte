<script lang="ts">
  import { Button, Icon, watch } from "@context/ui";
  import type { EnvironmentId, ProviderAuthResponse, ProviderAuthState, ServerProvider } from "@t3tools/contracts";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import {
    deriveAuthViewState,
    isSafeExternalUrl,
    runProviderAction,
    type ProviderActionState,
  } from "../lib/providerSetup";
  import {
    cancelProviderAuth,
    completeProviderAuth,
    logoutProviderAuth,
    respondProviderAuth,
    startProviderAuth,
  } from "../lib/t3Providers";
  import FormInput from "./FormInput.svelte";
  import Text from "./Text.svelte";

  const {
    environmentId,
    environmentLabel,
    provider,
    auth,
    authError,
  }: {
    environmentId: EnvironmentId;
    environmentLabel: string;
    provider: ServerProvider;
    auth: ProviderAuthState | null;
    authError: string | null;
  } = $props();

  let selectedMethodId = $state("");
  let fieldValues = $state<Record<string, string>>({});
  let callbackUrl = $state("");
  let terminalInput = $state("");
  const action = $state<ProviderActionState>({ busy: false, error: null });
  let copiedLink = $state(false);

  const view = $derived(deriveAuthViewState(provider, auth));
  const activeFlowId = $derived(auth?.flowId ?? null);
  const currentDraftKey = $derived(`${activeFlowId ?? ""}:${view.interaction?.id ?? ""}`);
  const methods = $derived(auth?.methods ?? []);
  const activeMethodId = $derived(methods.some((method) => method.id === selectedMethodId) ? selectedMethodId : "");
  const signInDisabled = $derived(action.busy || !provider.enabled || !provider.installed || auth === null);
  const providerName = $derived(provider.displayName ?? provider.instanceId);

  watch(
    () => currentDraftKey,
    () => {
      fieldValues = {};
      callbackUrl = "";
      terminalInput = "";
    },
  );

  function sendResponse(response: ProviderAuthResponse): Promise<boolean> {
    const flowId = auth?.flowId;
    const interactionId = view.interaction?.id;
    if (!flowId || !interactionId) return Promise.resolve(false);
    return runProviderAction(action, () =>
      respondProviderAuth(environmentId, {
        instanceId: provider.instanceId,
        flowId,
        interactionId,
        response,
      }),
    );
  }

  async function openSignInLink(): Promise<void> {
    if (!isSafeExternalUrl(view.url)) {
      action.error = plain(copy("agents.providers.auth_invalid_url"));
      return;
    }
    if (view.interaction?.type === "browser" && view.interaction.requiresConsent) {
      if (!(await sendResponse({ type: "browser", action: "accept" }))) return;
    }
    window.open(view.url, "_blank", "noopener,noreferrer");
  }

  async function copySignInLink(): Promise<void> {
    if (!view.url) return;
    try {
      await navigator.clipboard.writeText(view.url);
      copiedLink = true;
      setTimeout(() => (copiedLink = false), 1500);
      if (view.interaction?.type === "browser" && view.interaction.requiresConsent) {
        await sendResponse({ type: "browser", action: "accept" });
      }
    } catch {
      action.error = plain(copy("agents.providers.auth_copy_failed"));
    }
  }

  function askSignOut(): void {
    nav.ask(
      copy("agents.providers.confirm_sign_out", { provider: providerName, machine: environmentLabel }),
      () => void runProviderAction(action, () => logoutProviderAuth(environmentId, provider.instanceId)),
    );
  }

  function submitCredentials(event: SubmitEvent): void {
    event.preventDefault();
    void sendResponse({ type: "credentials", values: { ...fieldValues } }).then((ok) => {
      if (ok) fieldValues = {};
    });
  }

  function submitCallback(event: SubmitEvent): void {
    event.preventDefault();
    const flowId = auth?.flowId;
    const trimmed = callbackUrl.trim();
    if (!flowId || !trimmed) return;
    void runProviderAction(action, () =>
      completeProviderAuth(environmentId, { instanceId: provider.instanceId, flowId, callbackUrl: trimmed }),
    ).then((ok) => {
      if (ok) callbackUrl = "";
    });
  }

  function submitTerminal(event: SubmitEvent): void {
    event.preventDefault();
    const text = terminalInput;
    terminalInput = "";
    void sendResponse({ type: "terminal", data: `${text}\n` });
  }

  function pickMethod(): void {
    nav.openPicker({
      title: copy("agents.providers.auth_method"),
      current: activeMethodId,
      items: [
        { value: "", label: copy("agents.providers.auth_method_default") },
        ...methods.map((method) => ({
          value: method.id,
          label: method.name,
          ...(method.description ? { detail: method.description } : {}),
        })),
      ],
      onPick: (value) => (selectedMethodId = value),
    });
  }

  function signInLabelKey(): string {
    if (view.signedIn) return "agents.providers.auth_change";
    if (auth?.phase === "failed" || auth?.phase === "cancelled") {
      return view.usesCredentials ? "agents.providers.auth_retry_connect" : "agents.providers.auth_retry";
    }
    return view.usesCredentials ? "agents.providers.auth_connect" : "agents.providers.auth_sign_in";
  }
</script>

<div class="flex flex-col gap-2 px-3.5 py-2.5">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div class="flex min-w-0 flex-col gap-0.5">
      <span class="text-xs font-medium text-foreground"><Text text={copy("agents.providers.account")} /></span>
      <span class="text-2xs text-muted-foreground">
        {#if view.signedIn && !view.active && provider.auth.email?.trim()}
          <Text text={copy("agents.providers.auth_signed_in_as", { email: provider.auth.email.trim() })} />
        {:else if auth?.phase === "starting" && auth.message}
          {auth.message}
        {:else}
          <Text text={view.description} />
        {/if}
      </span>
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      {#if !view.active && methods.length > 1}
        <Button size="sm" variant="ghost" tabindex={-1} disabled={action.busy} onclick={pickMethod}>
          {methods.find((m) => m.id === activeMethodId)?.name ?? plain(copy("agents.providers.auth_method_default"))}
        </Button>
      {/if}

      {#if view.url && isSafeExternalUrl(view.url)}
        <Button size="sm" variant="default" tabindex={-1} disabled={action.busy} onclick={() => void openSignInLink()}>
          <Icon name="external-link" class="size-3.5" />
          <Text text={copy("agents.providers.auth_open_browser")} />
        </Button>
        <Button size="sm" variant="outline" tabindex={-1} disabled={action.busy} onclick={() => void copySignInLink()}>
          <Icon name={copiedLink ? "check" : "copy"} class="size-3.5" />
          <Text text={copy(copiedLink ? "agents.providers.copied" : "agents.providers.auth_copy_link")} />
        </Button>
      {/if}

      {#if view.needsExternalSetup && isSafeExternalUrl(provider.setup?.documentationUrl)}
        <a
          href={provider.setup.documentationUrl}
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex h-7 items-center gap-1.5 rounded-control border bg-background px-2.5 text-xs text-foreground hover:bg-muted"
        >
          <Text text={copy("agents.providers.auth_open_docs")} />
          <Icon name="external-link" class="size-3" />
        </a>
      {:else if view.active && activeFlowId}
        <Button
          size="sm"
          variant="ghost"
          tabindex={-1}
          disabled={action.busy}
          onclick={() =>
            void runProviderAction(action, () => cancelProviderAuth(environmentId, provider.instanceId, activeFlowId))}
        >
          <Text text={copy("agents.providers.cancel")} />
        </Button>
      {:else if view.canSignIn}
        <Button
          size="sm"
          variant="outline"
          tabindex={-1}
          disabled={signInDisabled}
          onclick={() =>
            void runProviderAction(action, () =>
              startProviderAuth(environmentId, provider.instanceId, activeMethodId || undefined),
            )}
        >
          <Icon name="key" class="size-3.5" />
          <Text text={copy(signInLabelKey())} />
        </Button>
      {/if}

      {#if view.canSignOut}
        <Button size="sm" variant="ghost" tabindex={-1} disabled={action.busy || auth === null} onclick={askSignOut}>
          <Text text={copy("agents.providers.auth_sign_out")} />
        </Button>
      {/if}
    </div>
  </div>

  {#if auth?.phase === "failed" && auth.message}
    <p role="alert" class="text-2xs text-destructive">{auth.message}</p>
  {:else if view.active && auth?.message && auth.phase === "waiting"}
    <p class="text-2xs text-muted-foreground">{auth.message}</p>
  {/if}

  {#if view.interaction?.type === "deviceCode"}
    <div class="flex items-center gap-2 rounded-control border bg-muted/40 px-2.5 py-2 text-xs">
      <span class="text-muted-foreground"><Text text={copy("agents.providers.auth_device_code")} /></span>
      <code class="select-all font-mono font-medium text-foreground">{view.interaction.userCode}</code>
    </div>
  {/if}

  {#if view.interaction?.type === "credentials"}
    <form class="flex flex-col gap-2 rounded-control border bg-muted/30 p-2.5" onsubmit={submitCredentials}>
      {#each view.interaction.fields as field (field.name)}
        <FormInput
          label={field.label}
          type={field.secret ? "password" : "text"}
          disabled={action.busy}
          value={fieldValues[field.name] ?? ""}
          onInput={(next: string) => {
            fieldValues = { ...fieldValues, [field.name]: next };
            action.error = null;
          }}
        />
      {/each}
      <div class="flex justify-end">
        <Button type="submit" size="sm" variant="default" tabindex={-1} disabled={action.busy}>
          <Text text={copy("agents.providers.auth_submit")} />
        </Button>
      </div>
    </form>
  {/if}

  {#if view.acceptsCallback}
    <form class="flex flex-col gap-2 rounded-control border bg-muted/30 p-2.5" onsubmit={submitCallback}>
      <FormInput
        label={copy("agents.providers.auth_callback_label")}
        type="url"
        placeholder="http://127.0.0.1:..."
        disabled={action.busy}
        value={callbackUrl}
        onInput={(next: string) => {
          callbackUrl = next;
          action.error = null;
        }}
      />
      <div class="flex justify-end">
        <Button type="submit" size="sm" variant="default" tabindex={-1} disabled={action.busy || !callbackUrl.trim()}>
          <Text text={copy("agents.providers.auth_continue")} />
        </Button>
      </div>
    </form>
  {/if}

  {#if view.interaction?.type === "terminal"}
    <form class="flex flex-col gap-2 rounded-control border bg-muted/30 p-2.5" onsubmit={submitTerminal}>
      <pre
        class="max-h-40 overflow-auto rounded-control border bg-background p-2 font-mono text-3xs whitespace-pre-wrap text-foreground">{view
          .interaction.output}</pre>
      <div class="flex items-center gap-1.5">
        <FormInput
          placeholder={plain(copy("agents.providers.auth_terminal_placeholder"))}
          disabled={action.busy}
          value={terminalInput}
          onInput={(next: string) => {
            terminalInput = next;
          }}
          class="min-w-0 flex-1"
        />
        <Button type="submit" size="sm" variant="outline" tabindex={-1} disabled={action.busy}>
          <Text text={copy("agents.providers.auth_send")} />
        </Button>
      </div>
    </form>
  {/if}

  {#if action.error ?? authError}
    <p role="alert" class="text-2xs text-destructive">{action.error ?? authError}</p>
  {/if}
</div>
