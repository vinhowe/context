import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatAttachment, EnvironmentId } from "./t3";

const uploadMock = vi.fn<(...args: unknown[]) => Promise<ChatAttachment>>();
const deleteMock = vi.fn<(...args: unknown[]) => void>();

vi.mock("./t3", () => ({
  uploadAttachment: (...args: unknown[]): Promise<ChatAttachment> => uploadMock(...args),
  deleteAttachmentUpload: (...args: unknown[]): void => {
    deleteMock(...args);
  },
}));

import {
  acquireComposerAttachments,
  releaseEmptyComposerAttachments,
  resetComposerAttachmentsRegistryForTest,
} from "./composerAttachments.svelte";

const ENV = "env-local" as EnvironmentId;

describe("composer draft attachment registry", () => {
  afterEach(() => {
    resetComposerAttachmentsRegistryForTest();
    uploadMock.mockReset();
    deleteMock.mockReset();
  });

  it("preserves pasted images across Composer unmounts/chat switches and drops empty drafts on release", async () => {
    uploadMock.mockResolvedValue({
      type: "image",
      id: "att-remote-1",
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 3,
    });
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:shot-1");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    const first = acquireComposerAttachments("thread-1", ENV);
    first.addFiles([new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" })]);
    await Promise.resolve();
    await Promise.resolve();

    // Unmounting Composer for thread-1 (switching to another chat) keeps non-empty attachments alive.
    releaseEmptyComposerAttachments("thread-1");
    expect(deleteMock).not.toHaveBeenCalled();

    // Switching back to thread-1 returns the exact same controller with the ready image intact.
    const second = acquireComposerAttachments("thread-1", ENV);
    expect(second).toBe(first);
    expect(second.items).toHaveLength(1);
    expect(second.items[0]?.status).toBe("ready");

    // Empty draft releases cleanly on unmount.
    const empty = acquireComposerAttachments("thread-2", ENV);
    releaseEmptyComposerAttachments("thread-2");
    expect(acquireComposerAttachments("thread-2", ENV)).not.toBe(empty);

    createUrl.mockRestore();
    revokeUrl.mockRestore();
  });
});
