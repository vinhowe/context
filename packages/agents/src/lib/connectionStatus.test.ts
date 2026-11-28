import { describe, expect, it } from "vitest";

import { computeConnectionStatus, type IssuesConnection } from "./connectionStatus";

const HUB_PHASES = ["connected", "connecting", "reconnecting", "disconnected"] as const;
const ISSUES_STATES: readonly IssuesConnection[] = ["live", "connecting", "offline", "idle"];

describe("computeConnectionStatus", () => {
  it("is healthy only when Hub WS is connected and Issues SSE is live", () => {
    const status = computeConnectionStatus("connected", "live");
    expect(status).toEqual({
      healthy: true,
      label: "",
      title: "Hub: connected, Issues: live",
    });
  });

  it("shows an issues problem label when Hub is connected but Issues SSE is not live", () => {
    expect(computeConnectionStatus("connected", "offline")).toEqual({
      healthy: false,
      label: "issues offline",
      title: "Hub: connected, Issues: offline",
    });
    expect(computeConnectionStatus("connected", "connecting")).toEqual({
      healthy: false,
      label: "issues connecting",
      title: "Hub: connected, Issues: connecting",
    });
    expect(computeConnectionStatus("connected", "idle")).toEqual({
      healthy: false,
      label: "issues connecting",
      title: "Hub: connected, Issues: idle",
    });
  });

  it("shows the Hub phase when Hub WS is not connected, regardless of Issues SSE state", () => {
    for (const phase of ["connecting", "reconnecting", "disconnected", "registering", "starting"]) {
      for (const issues of ISSUES_STATES) {
        expect(computeConnectionStatus(phase, issues)).toEqual({
          healthy: false,
          label: phase,
          title: `Hub: ${phase}, Issues: ${issues}`,
        });
      }
    }
  });

  it("covers every Hub WS x Issues SSE combination with zero middle dots in tooltips", () => {
    for (const phase of HUB_PHASES) {
      for (const issues of ISSUES_STATES) {
        const status = computeConnectionStatus(phase, issues);
        expect(status.healthy).toBe(phase === "connected" && issues === "live");
        expect(status.title).toBe(`Hub: ${phase}, Issues: ${issues}`);
        expect(status.title).not.toContain("·");
        expect(status.label).not.toContain("·");
        if (status.healthy) expect(status.label).toBe("");
        else expect(status.label.length).toBeGreaterThan(0);
      }
    }
  });
});
