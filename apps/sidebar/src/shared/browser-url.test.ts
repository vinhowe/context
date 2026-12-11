import { describe, expect, it } from "vitest";
import { classifyBrowserInput, normalizeBrowserUrl, normalizedUrlMatchKey } from "./browser-url";

describe("browser URL classification (IANA TLDs)", () => {
  it("recognizes modern IANA TLDs like .how and .vin unconditionally", () => {
    expect(classifyBrowserInput("vin.how")).toEqual({ kind: "url", url: "https://vin.how", reason: ".how" });
    expect(classifyBrowserInput("howe.vin")).toEqual({ kind: "url", url: "https://howe.vin", reason: ".vin" });
    expect(classifyBrowserInput("vin.how/posts")).toEqual({
      kind: "url",
      url: "https://vin.how/posts",
      reason: ".how",
    });
    expect(normalizeBrowserUrl("howe.vin")).toBe("https://howe.vin");
  });

  it("recognizes explicit schemes, localhost, IPv4, host:port, and shortlinks", () => {
    expect(classifyBrowserInput("https://example.com/a?b=1").kind).toBe("url");
    expect(classifyBrowserInput("chrome://extensions").kind).toBe("url");
    expect(classifyBrowserInput("localhost:5173")).toEqual({
      kind: "url",
      url: "http://localhost:5173",
      reason: "localhost",
    });
    expect(classifyBrowserInput("127.0.0.1:8080")).toEqual({
      kind: "url",
      url: "http://127.0.0.1:8080",
      reason: "ip",
    });
    expect(classifyBrowserInput("neutron:9330")).toEqual({
      kind: "url",
      url: "http://neutron:9330",
      reason: "host:port",
    });
    expect(classifyBrowserInput("go/roadmap")).toEqual({
      kind: "url",
      url: "http://go/roadmap",
      reason: "shortlink",
    });
  });

  it("keeps code filenames and plain searches as search queries", () => {
    expect(classifyBrowserInput("model.ts").kind).toBe("search");
    expect(classifyBrowserInput("App.svelte").kind).toBe("search");
    expect(classifyBrowserInput("package.json").kind).toBe("search");
    expect(classifyBrowserInput("README.md").kind).toBe("search");
    expect(classifyBrowserInput("lib.rs").kind).toBe("search");
    expect(classifyBrowserInput("tax filing").kind).toBe("search");
    expect(classifyBrowserInput("v1.2").kind).toBe("search");
    expect(normalizeBrowserUrl("model.ts")).toBe("https://www.google.com/search?q=model.ts");
  });

  it("still treats colliding ccTLDs as URLs when a path or scheme is given", () => {
    expect(classifyBrowserInput("example.md/about")).toEqual({
      kind: "url",
      url: "https://example.md/about",
      reason: ".md",
    });
    expect(classifyBrowserInput("https://foo.rs")).toEqual({
      kind: "url",
      url: "https://foo.rs",
      reason: "https",
    });
  });

  it("normalizes comparison keys for open-tab dedup", () => {
    expect(normalizedUrlMatchKey("https://www.vin.how/")).toBe("vin.how");
    expect(normalizedUrlMatchKey("http://vin.how")).toBe("vin.how");
  });
});
