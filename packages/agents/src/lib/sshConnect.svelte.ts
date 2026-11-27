/**
 * Connecting a machine over SSH from the new-thread form, as the full app's Add environment does:
 * list the hosts the desktop app finds, then set T3 up on the chosen one and pair with it.
 */
import type { DesktopBridge, DesktopDiscoveredSshHost, DesktopSshEnvironmentTarget } from "@t3tools/contracts";

import { nav } from "../keys/nav.svelte";
import { catalogStatus } from "./catalog";
import { copy } from "./copy";
import { desktopBridge } from "./desktop";
import { parseSshTarget } from "./ssh";
import { HOST_ROW, MACHINE_ROW, sshRows, TYPED_ROW, type KnownMachine } from "./sshHosts";
import { connectSsh, machines } from "./machines";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class SshConnect {
  /** The host being connected, while the desktop app sets it up. */
  connecting = $state<string | null>(null);
  hosts = $state<readonly DesktopDiscoveredSshHost[] | null>(null);
  readonly #onMachine: (id: string) => void;

  /** `onMachine` gets the machine to use: one already connected, or the one just connected. */
  constructor(onMachine: (id: string) => void) {
    this.#onMachine = onMachine;
  }

  open(known: () => readonly KnownMachine[]) {
    const bridge = desktopBridge;
    if (!bridge) {
      nav.message = copy("agents.ssh.needs_desktop");
      return;
    }
    this.hosts = null;
    bridge.discoverSshHosts().then(
      (hosts) => (this.hosts = hosts),
      () => (this.hosts = []),
    );
    nav.openPicker({
      title: copy("agents.form.connect_ssh_title"),
      items: [],
      source: {
        rows: (query) => sshRows(query, this.hosts ?? [], known()),
        empty: () => copy(this.hosts === null ? "agents.ssh.reading_config" : "agents.ssh.type_host"),
      },
      onPick: (value) => void this.#pick(bridge, value),
    });
  }

  async #pick(bridge: DesktopBridge, value: string) {
    if (value.startsWith(MACHINE_ROW)) {
      this.#onMachine(value.slice(MACHINE_ROW.length));
      return;
    }
    const name = value.startsWith(HOST_ROW) ? value.slice(HOST_ROW.length) : value.slice(TYPED_ROW.length);
    this.connecting = name;
    nav.message = copy("agents.ssh.connecting_message", { host: name });
    try {
      const id = await connectSsh(await this.#target(bridge, value, name));
      this.#onMachine(id);
      const label = machines().find((machine) => machine.id === id)?.label ?? name;
      nav.message = copy(catalogStatus.unsaved ? "agents.ssh.connected_unsaved" : "agents.ssh.connected_message", {
        label,
      });
      nav.point("form", "project");
    } catch (error) {
      nav.message = copy("agents.ssh.connect_failed", { host: name, error: errorText(error) });
    } finally {
      this.connecting = null;
    }
  }

  /** A typed host as typed; a configured alias as ~/.ssh/config resolves it (host, user, port). */
  async #target(bridge: DesktopBridge, value: string, name: string): Promise<DesktopSshEnvironmentTarget> {
    if (!value.startsWith(HOST_ROW)) {
      const typed = parseSshTarget(name);
      if (!typed) throw new Error(`“${name}” is not a host`);
      return typed;
    }
    const target = await bridge.resolveSshHost(name);
    const port = this.hosts?.find((candidate) => candidate.alias === name)?.port;
    return port == null ? target : { ...target, port };
  }
}
