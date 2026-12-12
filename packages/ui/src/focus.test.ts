import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { afterFocusLoss } from "./focus.ts";

class FakeNode {
  isConnected = true;
  readonly children = new Set<FakeNode>();
  readonly ownerDocument: { activeElement: FakeNode | null; hasFocus: () => boolean };

  constructor(ownerDocument: { activeElement: FakeNode | null; hasFocus: () => boolean }) {
    this.ownerDocument = ownerDocument;
  }

  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const child of this.children) {
      if (child.contains(other)) return true;
    }
    return false;
  }
}

const flushMicrotasks = () => new Promise<void>((resolve) => queueMicrotask(resolve));

void describe("afterFocusLoss", () => {
  void it("defers callbacks off the synchronous focusout stack and fires when focus leaves", async () => {
    const doc = { activeElement: null as FakeNode | null, hasFocus: () => true };
    const host = new FakeNode(doc);
    const outside = new FakeNode(doc);
    doc.activeElement = outside;

    const calls: boolean[] = [];
    afterFocusLoss(host as unknown as Element, { relatedTarget: null } as unknown as FocusEvent, (disconnected) => {
      calls.push(disconnected);
    });
    assert.deepEqual(calls, []);
    await flushMicrotasks();
    assert.deepEqual(calls, [false]);
  });

  void it("skips when focus stays inside container via relatedTarget or live activeElement", async () => {
    const doc = { activeElement: null as FakeNode | null, hasFocus: () => true };
    const host = new FakeNode(doc);
    const child = new FakeNode(doc);
    host.children.add(child);
    doc.activeElement = child;

    let calls = 0;
    afterFocusLoss(host as unknown as Element, { relatedTarget: child } as unknown as FocusEvent, () => {
      calls += 1;
    });
    afterFocusLoss(host as unknown as Element, { relatedTarget: null } as unknown as FocusEvent, () => {
      calls += 1;
    });
    await flushMicrotasks();
    assert.equal(calls, 0);
  });

  void it("skips detached containers by default and notifies when whenDisconnected is true", async () => {
    const doc = { activeElement: null as FakeNode | null, hasFocus: () => true };
    const host = new FakeNode(doc);

    const defaultCalls: boolean[] = [];
    const disconnectedCalls: boolean[] = [];
    afterFocusLoss(host as unknown as Element, { relatedTarget: null } as unknown as FocusEvent, (d) => {
      defaultCalls.push(d);
    });
    afterFocusLoss(
      host as unknown as Element,
      { relatedTarget: null } as unknown as FocusEvent,
      (d) => {
        disconnectedCalls.push(d);
      },
      { whenDisconnected: true },
    );

    // Simulate Chromium detaching the node right after synchronously firing focusout.
    host.isConnected = false;
    await flushMicrotasks();

    assert.deepEqual(defaultCalls, []);
    assert.deepEqual(disconnectedCalls, [true]);
  });

  void it("fires when window focus is lost even if activeElement remains inside container", async () => {
    const doc = { activeElement: null as FakeNode | null, hasFocus: () => false };
    const host = new FakeNode(doc);
    doc.activeElement = host;

    const calls: boolean[] = [];
    afterFocusLoss(host as unknown as Element, { relatedTarget: null } as unknown as FocusEvent, (d) => {
      calls.push(d);
    });
    await flushMicrotasks();
    assert.deepEqual(calls, [false]);
  });
});
