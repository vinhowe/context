import Foundation
import UIKit

extension ReviewStore {
  var activeAttachment: PendingReviewAttachment? {
    if let activeAttachmentId,
      let found = pendingAttachments.first(where: { $0.id == activeAttachmentId })
    {
      return found
    }
    return pendingAttachments.first
  }

  var hasDraftTitle: Bool {
    !draftTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var hasDraftContent: Bool {
    hasDraftTitle || !pendingAttachments.isEmpty
  }

  var canSubmitDraft: Bool {
    hasDraftContent
  }

  // MARK: - Sheet & Draft Mutations

  func openIssueSheet() {
    preSheetSnapshotPNG = captureKeyWindowPNG()
    isSheetOpen = true
  }

  func appendAttachment(_ attachment: PendingReviewAttachment) {
    pendingAttachments.append(attachment)
    activeAttachmentId = attachment.id
  }

  func appendImage(
    data: Data,
    ext: String = "png",
    boxes: [NormHighlightBox] = [],
    mode: ShotAnnotateMode = .highlight
  ) {
    guard !data.isEmpty else { return }
    let att = PendingReviewAttachment(
      data: data,
      kind: .image(ext: ext, boxes: boxes, mode: mode)
    )
    appendAttachment(att)
  }

  func appendVideo(_ result: AreaVideoResult) {
    let att = PendingReviewAttachment(
      data: result.data,
      kind: .video(ext: "mp4", durationSeconds: result.durationSeconds, thumbnailData: result.thumbnailData)
    )
    appendAttachment(att)
  }

  func selectAttachment(_ id: UUID) {
    guard pendingAttachments.contains(where: { $0.id == id }) else { return }
    activeAttachmentId = id
  }

  func removeAttachment(_ id: UUID) {
    guard let idx = pendingAttachments.firstIndex(where: { $0.id == id }) else { return }
    pendingAttachments.remove(at: idx)
    if activeAttachmentId == id {
      if idx < pendingAttachments.count {
        activeAttachmentId = pendingAttachments[idx].id
      } else if idx > 0 {
        activeAttachmentId = pendingAttachments[idx - 1].id
      } else {
        activeAttachmentId = nil
      }
    }
  }

  func updateAttachmentAnnotations(id: UUID, boxes: [NormHighlightBox], mode: ShotAnnotateMode) {
    guard let idx = pendingAttachments.firstIndex(where: { $0.id == id }) else { return }
    guard case .image(let ext, _, _) = pendingAttachments[idx].kind else { return }
    pendingAttachments[idx].kind = .image(ext: ext, boxes: boxes, mode: mode)
  }

  func replaceAttachment(id: UUID, with replacement: PendingReviewAttachment) {
    guard let idx = pendingAttachments.firstIndex(where: { $0.id == id }) else {
      appendAttachment(replacement)
      return
    }
    let updated = PendingReviewAttachment(id: id, data: replacement.data, kind: replacement.kind)
    pendingAttachments[idx] = updated
    activeAttachmentId = id
  }

  @discardableResult
  func pasteImagesFromClipboard() -> Int {
    let images: [UIImage]
    if let multiple = UIPasteboard.general.images, !multiple.isEmpty {
      images = multiple
    } else if let single = UIPasteboard.general.image {
      images = [single]
    } else {
      return 0
    }
    var added = 0
    for image in images {
      if let png = image.pngData(), !png.isEmpty {
        appendImage(data: png, ext: "png")
        added += 1
      }
    }
    return added
  }

  /// Appends a clean full-canvas screenshot without capturing the modal sheet UI itself.
  func captureQuickCanvasShotFromSheet() {
    if let cached = preSheetSnapshotPNG, !cached.isEmpty {
      preSheetSnapshotPNG = nil
      appendImage(data: cached, ext: "png")
      return
    }
    deferredCaptureTask?.cancel()
    isSheetOpen = false
    deferredCaptureTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(320))
      guard let self, !Task.isCancelled else { return }
      if let png = self.captureKeyWindowPNG(), !png.isEmpty {
        self.appendImage(data: png, ext: "png")
      }
      self.isSheetOpen = true
    }
  }

  func clearDraftForNextIssue() {
    draftTitle = ""
    pendingAttachments = []
    activeAttachmentId = nil
  }

  func resetDraft() {
    draftTitle = ""
    draftLater = false
    draftCreateMore = false
    draftQueuedCount = 0
    pendingAttachments = []
    activeAttachmentId = nil
    preSheetSnapshotPNG = nil
    captureTarget = .fresh
  }

  func submitDraft(viewport: CGSize, keepOpen: Bool) {
    let cleanTitle = draftTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    let fallbackTitle: String
    if pendingAttachments.count > 1 {
      fallbackTitle = "Visual issue (\(pendingAttachments.count) attachments)"
    } else if pendingAttachments.first?.isVideo == true {
      fallbackTitle = "Visual issue (area video)"
    } else {
      fallbackTitle = "Visual issue (canvas screenshot)"
    }
    let resolvedTitle = cleanTitle.isEmpty && !pendingAttachments.isEmpty ? fallbackTitle : cleanTitle
    let baked = pendingAttachments.map { $0.baked() }

    createIssue(
      title: resolvedTitle,
      intent: draftIntent,
      later: draftLater,
      attachments: baked,
      viewport: viewport
    )

    if keepOpen {
      draftQueuedCount += 1
      clearDraftForNextIssue()
    } else {
      resetDraft()
    }
  }

  // MARK: - Region & Video Capture Transitions

  func startRegionCapture(videoMode: Bool = false) {
    deferredCaptureTask?.cancel()
    videoRecorder.cancel()
    captureTarget = hasDraftContent ? .appendToSheet : .fresh
    startRegionCaptureInVideoMode = videoMode
    regionBackdropPNG = captureKeyWindowPNG()
    isCapturingRegion = true
  }

  func beginCaptureFromSheet(videoMode: Bool = false, replaceAttachmentId: UUID? = nil) {
    deferredCaptureTask?.cancel()
    videoRecorder.cancel()
    captureTarget = replaceAttachmentId.map { .replaceInSheet($0) } ?? .appendToSheet
    startRegionCaptureInVideoMode = videoMode
    isSheetOpen = false
    deferredCaptureTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(320))
      guard let self, !Task.isCancelled else { return }
      self.regionBackdropPNG = self.captureKeyWindowPNG()
      self.isCapturingRegion = true
    }
  }

  func beginAnnotateFromSheet(attachmentId: UUID) {
    guard let attachment = pendingAttachments.first(where: { $0.id == attachmentId }),
      !attachment.isVideo
    else { return }
    deferredCaptureTask?.cancel()
    videoRecorder.cancel()
    captureTarget = .annotateInSheet(attachmentId)
    startRegionCaptureInVideoMode = false
    regionBackdropPNG = attachment.data
    isSheetOpen = false
    deferredCaptureTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(260))
      guard let self, !Task.isCancelled else { return }
      self.isCapturingRegion = true
    }
  }

  func finishRegionScreenshot(
    boxes: [NormHighlightBox],
    mode: ShotAnnotateMode,
    openSheet: Bool,
    viewport: CGSize
  ) {
    let rawPNG = regionBackdropPNG
    let target = captureTarget
    isCapturingRegion = false
    startRegionCaptureInVideoMode = false
    regionBackdropPNG = nil
    captureTarget = .fresh

    switch target {
    case .annotateInSheet(let id):
      updateAttachmentAnnotations(id: id, boxes: boxes, mode: mode)
      isSheetOpen = true

    case .replaceInSheet(let id):
      if let rawPNG, !rawPNG.isEmpty {
        let replacement = PendingReviewAttachment(
          data: rawPNG,
          kind: .image(ext: "png", boxes: boxes, mode: mode)
        )
        replaceAttachment(id: id, with: replacement)
      }
      isSheetOpen = true

    case .appendToSheet:
      if let rawPNG, !rawPNG.isEmpty {
        appendImage(data: rawPNG, ext: "png", boxes: boxes, mode: mode)
      }
      isSheetOpen = true

    case .fresh:
      if openSheet {
        if let rawPNG, !rawPNG.isEmpty {
          appendImage(data: rawPNG, ext: "png", boxes: boxes, mode: mode)
        }
        isSheetOpen = true
      } else {
        let baked: [EncodedReviewAttachment]
        if let rawPNG, !rawPNG.isEmpty {
          let shot = PendingReviewAttachment(
            data: rawPNG,
            kind: .image(ext: "png", boxes: boxes, mode: mode)
          )
          baked = [shot.baked()]
        } else {
          baked = []
        }
        let label = boxes.isEmpty ? "Visual issue (canvas screenshot)" : "Visual issue (highlighted region)"
        createIssue(
          title: label,
          intent: .style,
          later: false,
          attachments: baked,
          viewport: viewport
        )
      }
    }
  }

  func startVideoRecording(rect: CGRect) {
    let target = captureTarget
    isCapturingRegion = false
    startRegionCaptureInVideoMode = false
    regionBackdropPNG = nil

    videoRecorder.start(rect: rect) { [weak self] result in
      guard let self else { return }
      self.captureTarget = .fresh
      if let result {
        if case .replaceInSheet(let id) = target {
          let replacement = PendingReviewAttachment(
            data: result.data,
            kind: .video(ext: "mp4", durationSeconds: result.durationSeconds, thumbnailData: result.thumbnailData)
          )
          self.replaceAttachment(id: id, with: replacement)
        } else {
          self.appendVideo(result)
        }
        self.isSheetOpen = true
      } else if target.returnsToSheet {
        self.isSheetOpen = true
      }
    }

    if !videoRecorder.isRecording {
      captureTarget = .fresh
      if target.returnsToSheet {
        isSheetOpen = true
      }
    }
  }

  func cancelRegionCapture() {
    deferredCaptureTask?.cancel()
    isCapturingRegion = false
    startRegionCaptureInVideoMode = false
    regionBackdropPNG = nil
    let shouldReopen = captureTarget.returnsToSheet
    captureTarget = .fresh
    if shouldReopen {
      isSheetOpen = true
    }
  }

  func cancelVideoRecording() {
    videoRecorder.cancel()
    let shouldReopen = captureTarget.returnsToSheet
    captureTarget = .fresh
    if shouldReopen {
      isSheetOpen = true
    }
  }
}
