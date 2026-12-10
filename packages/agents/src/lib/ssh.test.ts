import { describe, expect, it } from "vitest";

import type { PickerItem } from "../keys/picker";
import { plain } from "./copy";
import { formatSshTarget, parseSshTarget, sshTargetAlias } from "./ssh";
import { HOST_ROW, MACHINE_ROW, sshRows, TYPED_ROW } from "./sshHosts";

describe("parseSshTarget", () => {
  it("reads alias, user, port and bracketed IPv6 like the full app", () => {
    expect(parseSshTarget("neutron")).toEqual({
      alias: "neutron",
      hostname: "neutron",
      username: null,
      port: null,
    });
    expect(parseSshTarget(" user@box.local:2222 ")).toEqual({
      alias: "box.local",
      hostname: "box.local",
      username: "user",
      port: 2222,
    });
    expect(parseSshTarget("me@[::1]:22")).toMatchObject({
      hostname: "::1",
      username: "me",
      port: 22,
    });
  });

  it("refuses empty text, spaces and bad ports", () => {
    expect(parseSshTarget("")).toBeNull();
    expect(parseSshTarget("two words")).toBeNull();
    expect(parseSshTarget("host:70000")).toBeNull();
  });

  it("formats back to what was typed", () => {
    expect(formatSshTarget(parseSshTarget("user@box:2222")!)).toBe("user@box:2222");
    expect(formatSshTarget(parseSshTarget("me@[::1]:22")!)).toBe("me@[::1]:22");
  });

  it("extracts the ~/.ssh/config alias when it differs from the resolved hostname", () => {
    expect(sshTargetAlias({ alias: "mats.pod", hostname: "154.54.102.16", username: "v.howe", port: 14457 })).toBe(
      "mats.pod",
    );
    expect(sshTargetAlias(parseSshTarget("v.howe@154.54.102.16:14457")!)).toBeNull();
    expect(sshTargetAlias({ alias: " ", hostname: "10.0.0.1", username: null, port: null })).toBeNull();
  });
});

/** A row's item with its text as plain strings, data and catalog copy alike. */
const flat = (row: { item: PickerItem }) => ({
  value: row.item.value,
  label: plain(row.item.label),
  detail: row.item.detail === undefined ? undefined : plain(row.item.detail),
});

describe("sshRows", () => {
  const hosts = [
    {
      alias: "neutron",
      hostname: "host.local",
      username: "user",
      port: null,
      source: "ssh-config" as const,
    },
    {
      alias: "orc-compute",
      hostname: "10.0.0.5",
      username: null,
      port: 2200,
      source: "ssh-config" as const,
    },
    {
      alias: "old.example",
      hostname: "old.example",
      username: null,
      port: null,
      source: "known-hosts" as const,
    },
  ];

  it("lists discovered hosts with their address, filtered by alias", () => {
    expect(sshRows("", hosts, []).map((row) => [flat(row).value, flat(row).detail])).toEqual([
      [`${HOST_ROW}neutron`, "user@host.local"],
      [`${HOST_ROW}orc-compute`, "10.0.0.5:2200"],
      [`${HOST_ROW}old.example`, "old.example, from known_hosts"],
    ]);
    expect(sshRows("orc", hosts, [])[0]!.item.value).toBe(`${HOST_ROW}orc-compute`);
  });

  it("offers the typed text as a host unless it is an alias", () => {
    const rows = sshRows("me@build:2222", hosts, []);
    expect(flat(rows.at(-1)!)).toMatchObject({
      value: `${TYPED_ROW}me@build:2222`,
      label: "Connect to me@build:2222",
    });
    expect(sshRows("neutron", hosts, []).some((row) => row.item.value.startsWith(TYPED_ROW))).toBe(false);
  });

  it("points a host that is already a machine at that machine", () => {
    const rows = sshRows("", hosts, [{ id: "env-1", label: "neutron", address: "user@host.local" }]);
    expect(flat(rows[0]!)).toMatchObject({
      value: `${MACHINE_ROW}env-1`,
      detail: "connected, neutron",
    });
  });
});

describe("sshRows duplicates", () => {
  it("lists a host found in both ~/.ssh/config and known_hosts once, from the config", () => {
    const rows = sshRows(
      "",
      [
        { alias: "box", hostname: "box", username: null, port: null, source: "known-hosts" },
        { alias: "box", hostname: "box.lan", username: "me", port: null, source: "ssh-config" },
      ],
      [],
    );
    expect(rows.map((row) => flat(row).detail)).toEqual(["me@box.lan"]);
  });
});
