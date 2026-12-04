import Foundation

/// Distinguishes static annotated screenshots from recorded area videos in a pending issue draft.
enum PendingAttachmentKind: Equatable, Sendable {
  case image(ext: String, boxes: [NormHighlightBox], mode: ShotAnnotateMode)
  case video(ext: String, durationSeconds: Int, thumbnailData: Data?)
}

/// Final byte payload + file extension ready to store as a content-addressed issue asset.
struct EncodedReviewAttachment: Equatable, Sendable {
  let data: Data
  let ext: String
}

/// Output of a completed `AreaVideoRecorder` session.
struct AreaVideoResult: Equatable, Sendable {
  let data: Data
  let durationSeconds: Int
  let thumbnailData: Data?
}

/// One unsent screenshot or area video held inside the persistent iPad issue draft.
struct PendingReviewAttachment: Identifiable, Equatable, Sendable {
  let id: UUID
  var data: Data
  var kind: PendingAttachmentKind

  init(id: UUID = UUID(), data: Data, kind: PendingAttachmentKind) {
    self.id = id
    self.data = data
    self.kind = kind
  }

  var isVideo: Bool {
    if case .video = kind { return true }
    return false
  }

  var ext: String {
    switch kind {
    case .image(let ext, _, _): ext
    case .video(let ext, _, _): ext
    }
  }

  var boxes: [NormHighlightBox] {
    if case .image(_, let boxes, _) = kind { return boxes }
    return []
  }

  var mode: ShotAnnotateMode {
    if case .image(_, _, let mode) = kind { return mode }
    return .highlight
  }

  var videoDurationSeconds: Int? {
    if case .video(_, let seconds, _) = kind { return seconds }
    return nil
  }

  var videoThumbnailData: Data? {
    if case .video(_, _, let thumb) = kind { return thumb }
    return nil
  }

  /// Bakes highlight/crop annotations for static images; passes videos through untouched.
  func baked() -> EncodedReviewAttachment {
    switch kind {
    case .video(let ext, _, _):
      return EncodedReviewAttachment(data: data, ext: ext)
    case .image(let ext, let boxes, let mode):
      guard !boxes.isEmpty,
        let rendered = ShotAnnotatorRenderer.render(pngData: data, boxes: boxes, mode: mode)
      else {
        return EncodedReviewAttachment(data: data, ext: ext)
      }
      return EncodedReviewAttachment(data: rendered, ext: "png")
    }
  }
}

/// Tracks what `RegionCaptureOverlay` and `AreaVideoRecorder` should do on completion or cancellation.
enum CaptureSessionTarget: Equatable, Sendable {
  case fresh
  case appendToSheet
  case replaceInSheet(UUID)
  case annotateInSheet(UUID)

  var returnsToSheet: Bool {
    self != .fresh
  }
}

enum ReviewAttachmentFormatting {
  static func isVideoExt(_ ext: String) -> Bool {
    ["mp4", "webm", "mov", "m4v", "ogv"].contains(ext.lowercased())
  }

  static func formatDuration(_ seconds: Int) -> String {
    let clamped = max(0, seconds)
    return String(format: "%d:%02d", clamped / 60, clamped % 60)
  }

  static func detectImageExt(_ data: Data) -> String {
    let bytes = [UInt8](data.prefix(12))
    if bytes.count >= 4, bytes[0] == 0x89, bytes[1] == 0x50, bytes[2] == 0x4E, bytes[3] == 0x47 {
      return "png"
    }
    if bytes.count >= 3, bytes[0] == 0xFF, bytes[1] == 0xD8, bytes[2] == 0xFF {
      return "jpg"
    }
    if bytes.count >= 12,
      bytes[0] == 0x52, bytes[1] == 0x49, bytes[2] == 0x46, bytes[3] == 0x46,
      bytes[8] == 0x57, bytes[9] == 0x45, bytes[10] == 0x42, bytes[11] == 0x50
    {
      return "webp"
    }
    return "png"
  }
}
