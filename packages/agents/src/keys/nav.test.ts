import { afterEach, describe, expect, it, vi } from "vitest";

import { plain } from "../lib/copy";
import { Nav } from "./nav.svelte";

/** A region whose entries the test changes, as live data would. */
function region(initial: string[]) {
  const list = { ids: initial, activated: [] as (string | null)[] };
  const spec = {
    ids: () => list.ids,
    actions: { activate: (id: string | null) => void list.activated.push(id) },
  };
  return { list, spec };
}

describe("Nav", () => {
  it("keeps the request cursor on the chosen entry when another request appears before it", () => {
    const nav = new Nav();
    const { list, spec } = region(["q|opt1", "q|opt2", "q|send"]);
    nav.register("transcript", { ids: () => ["t1"] });
    nav.register("requests", { ...spec, transient: true });
    nav.run("goRequests", 1);
    list.ids = ["a|accept", "a|decline", ...list.ids];
    expect(nav.cursor("requests")).toBe("q|opt1");
    nav.run("activate", 1);
    expect(list.activated).toEqual(["q|opt1"]);
  });

  it("does not act on a neighbour the reader never chose", () => {
    const nav = new Nav();
    const { list, spec } = region(["a|accept", "a|decline", "b|accept", "b|decline"]);
    nav.register("requests", { ...spec, transient: true });
    nav.run("goRequests", 1);
    nav.run("activate", 1);
    expect(list.activated).toEqual(["a|accept"]);
    // Request a is answered and goes away; the cursor shows b's first option.
    list.ids = ["b|accept", "b|decline"];
    expect(nav.cursor("requests")).toBe("b|accept");
    nav.run("activate", 1);
    expect(list.activated).toEqual(["a|accept"]);
    expect(nav.message === null ? "" : plain(nav.message)).toMatch(/Press again/);
    nav.run("activate", 1);
    expect(list.activated).toEqual(["a|accept", "b|accept"]);
  });

  it("lands on the real neighbour after the list reordered", () => {
    const nav = new Nav();
    const threads = { ids: ["a", "b", "c", "d", "x"] };
    nav.register("sidebar", { ids: () => threads.ids });
    nav.place("sidebar", "x");
    threads.ids = ["x", "a", "b", "c", "d"];
    expect(nav.cursor("sidebar")).toBe("x");
    threads.ids = ["a", "b", "c", "d"];
    expect(nav.cursor("sidebar")).toBe("a");
  });

  it("settles the keyboard when a request goes, so the next request cannot take it", () => {
    const nav = new Nav();
    nav.register("transcript", { ids: () => ["t1"] });
    const unregister = nav.register("requests", { ids: () => ["r|accept"], transient: true });
    nav.run("goRequests", 1);
    expect(nav.region).toBe("requests");
    unregister();
    expect(nav.region).toBe("transcript");
    nav.register("requests", { ids: () => ["s|accept"], transient: true });
    expect(nav.region).toBe("transcript");
  });

  it("keeps the keyboard in the transcript across a thread switch", () => {
    const nav = new Nav();
    nav.register("sidebar", { ids: () => ["a", "b"] });
    const unregister = nav.register("transcript", { ids: () => ["t1"] });
    nav.focus("transcript");
    unregister();
    nav.register("transcript", { ids: () => ["u1"] });
    expect(nav.region).toBe("transcript");
  });

  it("never falls back passively into an external onActivate region during thread or route swaps", () => {
    const nav = new Nav();
    let activations = 0;
    nav.register("sidebar", { ids: () => [], onActivate: () => (activations += 1) });
    const unregisterTranscript = nav.register("transcript", { ids: () => ["t1"] });
    nav.focus("transcript");
    expect(nav.region).toBe("transcript");

    // Unmounting transcript during a thread switch or `gn` -> NewThread must not activate external sidebar.
    unregisterTranscript();
    expect(nav.region).toBeNull();
    expect(activations).toBe(0);

    // Registering NewThread's form after `nav.focus("form")` keeps focus cleanly in form.
    nav.focus("form");
    nav.register("form", { ids: () => ["project"] });
    expect(nav.region).toBe("form");
    expect(activations).toBe(0);

    // Deliberate regionPrevious (`H`) or `nav.focus("sidebar")` activates the external sidebar without clobbering `form`.
    nav.run("regionPrevious", 1);
    expect(activations).toBe(1);
    expect(nav.region).toBe("form");
  });

  it("starts a new transcript at its end and follows it", () => {
    const nav = new Nav();
    const items = { ids: ["1", "2"] };
    nav.register("transcript", { ids: () => items.ids, follow: true });
    expect(nav.cursor("transcript")).toBe("2");
    items.ids = ["1", "2", "3"];
    expect(nav.cursor("transcript")).toBe("3");
    nav.run("up", 1);
    items.ids = ["1", "2", "3", "4"];
    expect(nav.cursor("transcript")).toBe("2");
  });
});

describe("Nav picker", () => {
  const items = [
    { value: "full-access", label: "Full access" },
    { value: "auto-accept-edits", label: "Ask before commands" },
    { value: "approval-required", label: "Ask before everything" },
  ];
  const open = (current?: string) => {
    const nav = new Nav();
    const picked: string[] = [];
    nav.openPicker({
      title: "Access",
      items,
      ...(current === undefined ? {} : { current }),
      onPick: (value) => void picked.push(value),
    });
    return { nav, picked };
  };
  const type = (nav: Nav, text: string) => {
    for (const char of text) nav.pickerKey(char === " " ? "<Space>" : char, false);
  };

  it("opens on the current value", () => {
    const { nav } = open("approval-required");
    expect(nav.pickerMatches()[nav.pickerIndex()]!.item.value).toBe("approval-required");
  });

  it("filters as you type and picks the best match", () => {
    const { nav, picked } = open("full-access");
    type(nav, "every");
    expect(nav.pickerMatches().map((match) => match.item.value)).toEqual(["approval-required"]);
    nav.pickerKey("<CR>", false);
    expect(picked).toEqual(["approval-required"]);
    expect(nav.picker).toBeNull();
  });

  it("moves with arrows and Ctrl+N/P, stopping at the ends", () => {
    const { nav, picked } = open();
    nav.pickerKey("<C-n>", false);
    nav.pickerKey("<Down>", false);
    nav.pickerKey("<C-n>", false);
    nav.pickerKey("<C-p>", false);
    nav.pickerKey("<CR>", false);
    expect(picked).toEqual(["auto-accept-edits"]);
  });

  it("edits the query with Backspace and Ctrl+U", () => {
    const { nav } = open();
    type(nav, "askx");
    expect(nav.pickerMatches()).toEqual([]);
    nav.pickerKey("<BS>", false);
    expect(nav.pickerMatches()).toHaveLength(2);
    nav.pickerKey("<C-u>", false);
    expect(nav.picker!.query).toBe("");
  });

  it("closes on Esc without picking, and ignores a held Enter", () => {
    const { nav, picked } = open();
    nav.pickerKey("<CR>", true);
    expect(nav.picker).not.toBeNull();
    nav.pickerKey("<Esc>", false);
    expect(nav.picker).toBeNull();
    expect(picked).toEqual([]);
  });

  it("picks nothing when nothing matches", () => {
    const { nav, picked } = open();
    type(nav, "zzz");
    nav.pickerKey("<CR>", false);
    expect(picked).toEqual([]);
    expect(nav.picker).not.toBeNull();
  });

  it("lets a source keep the picker open, complete on Tab and choose its own row", () => {
    const nav = new Nav();
    const picked: string[] = [];
    const row = (value: string) => ({ item: { value, label: value }, score: 0, positions: [] });
    nav.openPicker({
      title: "Folders",
      items: [],
      query: "~/",
      source: {
        rows: (query) => [row(`add:${query}`), row("dev"), row("docs")],
        autoIndex: (query) => (query.endsWith("/") ? 0 : 1),
        enter: (query, item) => (item.value.startsWith("add:") ? null : `${query}${item.value}/`),
        complete: (query) => `${query}x`,
      },
      onPick: (value) => void picked.push(value),
    });
    expect(nav.pickerIndex()).toBe(0);
    type(nav, "d");
    expect(nav.pickerIndex()).toBe(1);
    nav.pickerKey("<C-n>", false);
    nav.pickerKey("<CR>", false);
    expect(nav.picker!.query).toBe("~/ddocs/");
    expect(picked).toEqual([]);
    nav.pickerKey("<Tab>", false);
    expect(nav.picker!.query).toBe("~/ddocs/x");
    nav.pickerKey("<Up>", false);
    nav.pickerKey("<CR>", false);
    expect(picked).toEqual(["add:~/ddocs/x"]);
  });

  it("hands the typed text to onPick and tells the owner when closed", () => {
    const nav = new Nav();
    const events: string[] = [];
    const row = { item: { value: "send", label: "Password" }, score: 0, positions: [] };
    const open = () =>
      nav.openPicker({
        title: "SSH",
        items: [],
        secret: true,
        source: { rows: () => [row] },
        onPick: (value, query) => void events.push(`pick ${value} ${query}`),
        onCancel: () => void events.push("cancel"),
      });
    open();
    type(nav, "hunter2");
    nav.pickerKey("<CR>", false);
    open();
    nav.pickerKey("<Esc>", false);
    open();
    open(); // a picker replacing another cancels the first
    expect(events).toEqual(["pick send hunter2", "cancel", "cancel"]);
  });

  it("dispatches registered goOutliner global action", () => {
    const nav = new Nav();
    let opened = 0;
    const stop = nav.registerGlobal("goOutliner", () => {
      opened++;
    });
    nav.run("goOutliner", 1);
    expect(opened).toBe(1);
    stop();
    nav.run("goOutliner", 1);
    expect(opened).toBe(1);
    expect(nav.message).toBeNull();
  });

  it("dispatches registered goCanvas global action", () => {
    const nav = new Nav();
    let opened = 0;
    const stop = nav.registerGlobal("goCanvas", () => {
      opened++;
    });
    nav.run("goCanvas", 1);
    expect(opened).toBe(1);
    stop();
    nav.run("goCanvas", 1);
    expect(opened).toBe(1);
    expect(nav.message).toBeNull();
  });
});

describe("Nav.focusRootIfOutside", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is a no-op when document.activeElement is already root, while still clearing held", () => {
    const nav = new Nav();
    const focus = vi.fn();
    const root = { focus } as unknown as HTMLElement;
    nav.attach(root);
    nav.held = true;
    vi.stubGlobal("document", { activeElement: root, querySelector: () => null });

    nav.focusRootIfOutside();

    expect(nav.held).toBe(false);
    expect(focus).not.toHaveBeenCalled();
  });

  it("is a no-op when activeElement is inside the given container", () => {
    const nav = new Nav();
    const focus = vi.fn();
    const root = { focus } as unknown as HTMLElement;
    const editor = {} as Node;
    const container = { contains: (node: Node | null) => node === editor } as unknown as Node;
    nav.attach(root);
    vi.stubGlobal("document", { activeElement: editor, querySelector: () => null });

    nav.focusRootIfOutside(container);

    expect(focus).not.toHaveBeenCalled();
  });

  it("focuses root when activeElement is outside both root and container and no modal blocks", () => {
    const nav = new Nav();
    const focus = vi.fn();
    const root = { focus } as unknown as HTMLElement;
    const other = {} as Node;
    const container = { contains: () => false } as unknown as Node;
    nav.attach(root);
    vi.stubGlobal("document", { activeElement: other, querySelector: () => null });

    nav.focusRootIfOutside(container);

    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("does not steal focus when a blocking modal is mounted", () => {
    const nav = new Nav();
    const focus = vi.fn();
    const root = { focus } as unknown as HTMLElement;
    const other = {} as Node;
    nav.attach(root);
    vi.stubGlobal("document", { activeElement: other, querySelector: () => ({}) });

    nav.focusRootIfOutside();

    expect(focus).not.toHaveBeenCalled();
  });
});
