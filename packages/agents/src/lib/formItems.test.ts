import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { buildNewThreadRows, CONNECT, machineNote, SETUP } from "./formItems";
import type { Machine } from "./machines";

const machine = (overrides: Partial<Machine> & Pick<Machine, "id" | "label" | "kind">): Machine => ({
  address: null,
  ...overrides,
});

describe("machineNote", () => {
  it("omits a note for local machines and returns the address or kind for remote ones", () => {
    const local = machine({ id: "env-local" as EnvironmentId, label: "This Mac", kind: "local" });
    const ssh = machine({ id: "env-ssh" as EnvironmentId, label: "neutron", kind: "ssh", address: "user@host" });
    const sshNoAddr = machine({ id: "env-ssh-2" as EnvironmentId, label: "box", kind: "ssh" });
    const remote = machine({
      id: "env-remote" as EnvironmentId,
      label: "cloud",
      kind: "remote",
      address: "t3.example.com",
    });

    expect(machineNote(local)).toBeUndefined();
    expect(machineNote(ssh)).toBe("user@host");
    expect(machineNote(sshNoAddr)).toBe("ssh");
    expect(machineNote(remote)).toBe("t3.example.com");
  });

  it("omits detail on local machine picker items while preserving remote addresses", () => {
    const noop = () => undefined;
    const rows = buildNewThreadRows({
      showMachines: true,
      canConnectSsh: true,
      machines: [
        machine({ id: "env-local" as EnvironmentId, label: "This Mac", kind: "local" }),
        machine({ id: "env-ssh" as EnvironmentId, label: "neutron", kind: "ssh", address: "user@host" }),
      ],
      environmentId: "env-local",
      projects: [],
      scratchRoot: null,
      projectId: "",
      isGitProject: false,
      refs: [],
      workspaceMode: "local",
      baseRef: "",
      providers: [],
      instanceId: "",
      models: [],
      model: "",
      optionDescriptors: [],
      runtimeMode: "full-access",
      interactionMode: "default",
      setters: {
        machine: noop,
        project: noop,
        workspace: noop,
        branch: noop,
        provider: noop,
        model: noop,
        traits: noop,
        access: noop,
        mode: noop,
      },
    });
    const machineRow = rows.find((row) => row.id === "machine");
    expect(machineRow?.items).toEqual([
      { value: "env-local", label: "This Mac" },
      { value: "env-ssh", label: "neutron", detail: "user@host" },
      {
        value: CONNECT,
        label: { copy: "agents.form.connect_ssh" },
        detail: { copy: "agents.form.ssh_config" },
      },
    ]);
    expect(rows.find((row) => row.id === "provider")?.items).toEqual([
      { value: SETUP, label: { copy: "agents.form.setup_providers" }, detail: "S" },
    ]);
    expect(rows.find((row) => row.id === "mode")?.items.map((item) => item.value)).toEqual(["default", "plan"]);
    expect(rows.find((row) => row.id === "traits")).toBeUndefined();
  });
});
