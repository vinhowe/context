/**
 * The rows of the "Connect over SSH" picker: hosts from `~/.ssh/config` and `known_hosts`, as the
 * desktop app finds them, then the typed text as a host of its own (`user@host:port`).
 */
import type { DesktopDiscoveredSshHost } from "@t3tools/contracts";

import { fuzzyFilter, type FuzzyMatch } from "@context/ui/keys";
import type { PickerItem } from "../keys/picker";
import { copy } from "./copy";
import { formatSshTarget, parseSshTarget } from "./ssh";

export const HOST_ROW = "host:";
export const TYPED_ROW = "typed:";
export const MACHINE_ROW = "machine:";

export interface KnownMachine {
  readonly id: string;
  readonly label: string;
  readonly address: string | null;
}

export function sshRows(
  query: string,
  hosts: readonly DesktopDiscoveredSshHost[],
  machines: readonly KnownMachine[],
): FuzzyMatch<PickerItem>[] {
  // A host can be in both ~/.ssh/config and known_hosts; the config entry says more.
  const unique = [...hosts]
    .toSorted((a, b) => Number(a.source !== "ssh-config") - Number(b.source !== "ssh-config"))
    .filter((host, index, all) => all.findIndex((other) => other.alias === host.alias) === index);
  const rows: FuzzyMatch<PickerItem>[] = fuzzyFilter(unique, query, (host) => host.alias).map(
    ({ item: host, score, positions }) => {
      const address = formatSshTarget(host);
      const saved = machines.find((machine) => machine.address === address || machine.address === host.alias);
      return {
        item: saved
          ? {
              value: `${MACHINE_ROW}${saved.id}`,
              label: host.alias,
              detail: copy("agents.ssh.connected", { label: saved.label }),
            }
          : {
              value: `${HOST_ROW}${host.alias}`,
              label: host.alias,
              detail: host.source === "ssh-config" ? address : copy("agents.ssh.known_host", { address }),
            },
        score,
        positions,
      };
    },
  );
  const typed = query.trim();
  const target = parseSshTarget(typed);
  if (target && !hosts.some((host) => host.alias === typed)) {
    rows.push({
      item: {
        value: `${TYPED_ROW}${typed}`,
        label: copy("agents.ssh.connect_to", { host: typed }),
        detail: formatSshTarget(target),
      },
      score: 0,
      positions: [],
    });
  }
  return rows;
}
