<script lang="ts">
  import { Button, Icon, watch } from "@context/ui";
  import type { EnvironmentId, ProviderAuthResponse, ProviderAuthState, ServerProvider } from "@t3tools/contracts";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import { deriveAuthViewState, isSafeExternalUrl, setupErrorText } from "../lib/providerSetup";
  import {
    cancelProviderAuth,
    completeProviderAuth,
    logoutProviderAuth,
    respondProviderAuth,
    startProviderAuth,
  } from "../lib/t3Providers";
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
  let busy = $state(false);
  let error = $state<string | null>(null);
  let copiedLink = $state(false);

  const view = $derived(deriveAuthViewState(provider, auth));
  const activeFlowId = $derived(auth?.flowId ?? null);
  const currentDraftKey = $derived(`${activeFlowId ?? ""}:${view.interaction?.id ?? ""}`);
  const methods = $derived(auth?.methods ?? []);
  const activeMethodId = $derived(methods.some((method) => method.id === selectedMethodId) ? selectedMethodId : "");
  const signInDisabled = $derived(busy || !provider.enabled || !provider.installed || auth === null);
  const providerName = $derived(provider.displayName ?? provider.instanceId);

  watch(
    () => currentDraftKey,
    () => {
      fieldValues = {};
      callbackUrl = "";
      terminalInput = "";
    },
  );

  async function runAction(task: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    busy = true;
    error = null;
    try {
      await task();
      return true;
    } catch (cause: unknown) {
      error = setupErrorText(cause);
      return false;
    } finally {
      busy = false;
    }
  }

  function sendResponse(response: ProviderAuthResponse): Promise<boolean> {
    const flowId = auth?.flowId;
    const interactionId = view.interaction?.id;
    if (!flowId || !interactionId) return Promise.resolve(false);
    return runAction(() =>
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
      error = plain(copy("agents.providers.auth_invalid_url"));
      return;
    }
    if (view.interaction?.type === "browser" && view.interaction.requiresConsent) {
      const accepted = await sendResponse({ type: "browser", action: "accept" });
      if (!accepted) return;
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
      error = plain(copy("agents.providers.auth_copy_failed"));
    }
  }

  function startSignIn(): void {
    void runAction(() => startProviderAuth(environmentId, provider.instanceId, activeMethodId || undefined));
  }

  function cancelSignIn(): void {
    const flowId = auth?.flowId;
    if (!flowId) return;
    void runAction(() => cancelProviderAuth(environmentId, provider.instanceId, flowId));
  }

  function askSignOut(): void {
    nav.ask(
      copy("agents.providers.confirm_sign_out", { provider: providerName, machine: environmentLabel }),
      () => void runAction(() => logoutProviderAuth(environmentId, provider.instanceId)),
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
    void runAction(() =>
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

  function onInputKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    (event.currentTarget as HTMLInputElement).blur();
    nav.leaveEditor();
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
        <Button size="sm" variant="ghost" tabindex={-1} disabled={busy} onclick={pickMethod}>
          {methods.find((m) => m.id === activeMethodId)?.name ?? plain(copy("agents.providers.auth_method_default"))}
        </Button>
      {/if}

      {#if view.url && isSafeExternalUrl(view.url)}
        <Button size="sm" variant="default" tabindex={-1} disabled={busy} onclick={() => void openSignInLink()}>
          <Icon name="external-link" class="size-3.5" />
          <Text text={copy("agents.providers.auth_open_browser")} />
        </Button>
        <Button size="sm" variant="outline" tabindex={-1} disabled={busy} onclick={() => void copySignInLink()}>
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
        <Button size="sm" variant="ghost" tabindex={-1} disabled={busy} onclick={cancelSignIn}>
          <Text text={copy("agents.providers.cancel")} />
        </Button>
      {:else if view.canSignIn}
        <Button size="sm" variant="outline" tabindex={-1} disabled={signInDisabled} onclick={startSignIn}>
          <Icon name="key" class="size-3.5" />
          <Text text={copy(signInLabelKey())} />
        </Button>
      {/if}

      {#if view.canSignOut}
        <Button size="sm" variant="ghost" tabindex={-1} disabled={busy || auth === null} onclick={askSignOut}>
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
        <label class="flex flex-col gap-1 text-2xs text-muted-foreground">
          <span>{field.label}</span>
          <input
            type={field.secret ? "password" : "text"}
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck={false}
            disabled={busy}
            value={fieldValues[field.name] ?? ""}
            oninput={(event) => {
              fieldValues = { ...fieldValues, [field.name]: event.currentTarget.value };
              error = null;
            }}
            onkeydown={onInputKeydown}
            class="h-7 rounded-control border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-2 focus:outline-ring"
          />
        </label>
      {/each}
      <div class="flex justify-end">
        <Button type="submit" size="sm" variant="default" tabindex={-1} disabled={busy}>
          <Text text={copy("agents.providers.auth_submit")} />
        </Button>
      </div>
    </form>
  {/if}

  {#if view.acceptsCallback}
    <form class="flex flex-col gap-2 rounded-control border bg-muted/30 p-2.5" onsubmit={submitCallback}>
      <label class="flex flex-col gap-1 text-2xs text-muted-foreground">
        <span><Text text={copy("agents.providers.auth_callback_label")} /></span>
        <input
          type="url"
          autocomplete="off"
          spellcheck={false}
          disabled={busy}
          placeholder="http://127.0.0.1:..."
          value={callbackUrl}
          oninput={(event) => {
            callbackUrl = event.currentTarget.value;
            error = null;
          }}
          onkeydown={onInputKeydown}
          class="h-7 rounded-control border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-2 focus:outline-ring"
        />
      </label>
      <div class="flex justify-end">
        <Button type="submit" size="sm" variant="default" tabindex={-1} disabled={busy || !callbackUrl.trim()}>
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
        <input
          type="text"
          autocomplete="off"
          spellcheck={false}
          disabled={busy}
          placeholder={plain(copy("agents.providers.auth_terminal_placeholder"))}
          value={terminalInput}
          oninput={(event) => (terminalInput = event.currentTarget.value)}
          onkeydown={onInputKeydown}
          class="h-7 min-w-0 flex-1 rounded-control border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-2 focus:outline-ring"
        />
        <Button type="submit" size="sm" variant="outline" tabindex={-1} disabled={busy}>
          <Text text={copy("agents.providers.auth_send")} />
        </Button>
      </div>
    </form>
  {/if}

  {#if error ?? authError}
    <p role="alert" class="text-2xs text-destructive">{error ?? authError}</p>
  {/if}
</div>
