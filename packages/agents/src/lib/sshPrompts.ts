/**
 * SSH asking for a password or passphrase while it connects a machine. The desktop app relays the
 * prompt; Lite asks in a picker that shows dots. Esc answers "cancel". A prompt that expires or is
 * answered elsewhere closes its picker.
 */
import { nav } from "../keys/nav.svelte";
import { desktopBridge } from "./desktop";
import { copy } from "./copy";

export function startSshPrompts(): () => void {
  const bridge = desktopBridge;
  if (!bridge) return () => undefined;
  let open: string | null = null;
  const answer = (requestId: string, password: string | null) => {
    if (open === requestId) open = null;
    // A prompt answered twice, or after it expired: nothing to do.
    bridge.resolveSshPasswordPrompt(requestId, password).catch(() => undefined);
  };
  const stopPrompts = bridge.onSshPasswordPrompt((request) => {
    open = request.requestId;
    const who = request.username ? `${request.username}@${request.destination}` : request.destination;
    nav.openPicker({
      title: copy("agents.ssh.prompt_title", { who }),
      items: [],
      secret: true,
      // Typed characters are the password, never a filter.
      source: {
        rows: () => [
          {
            item: {
              value: "send",
              label: request.prompt.trim() || copy("agents.ssh.password"),
              detail: copy("agents.ssh.enter_sends"),
            },
            score: 0,
            positions: [],
          },
        ],
        empty: () => "",
      },
      onPick: (_value, password) => answer(request.requestId, password),
      onCancel: () => answer(request.requestId, null),
    });
  });
  const stopSettled = bridge.onSshPasswordPromptSettled((requestId) => {
    if (open !== requestId) return;
    open = null;
    // Answered or expired elsewhere: close without answering again.
    if (nav.picker?.secret) nav.picker = null;
  });
  return () => {
    stopPrompts();
    stopSettled();
  };
}
