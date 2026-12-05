import Foundation
import UIKit

/// Shared validation for widget snapshot data URLs (delegates to canonical Rust `canvas-schema` via `CanvasClientFFI`).
enum WidgetSnapshotUrlSafety {
  static let maxSnapshotBytes = 512 * 1024
  static let preferredPngMaxBytes = 96 * 1024

  static func isSafeSnapshotDataUrl(_ url: String) -> Bool {
    CanvasClientFFI.staticCall("is_safe_widget_snapshot_url", ["url": url]) ?? false
  }
}

/// Encode a `WKWebView` snapshot `UIImage` into a compact validated PNG/JPEG data URL within the snapshot byte limit.
/// Keeps lossless PNG for small flat UI snapshots (`<= 96 KB`) and falls back to compact JPEG for large/3D captures.
func encodeBoundedWidgetSnapshotDataUrl(_ image: UIImage) -> String? {
  if let png = image.pngData(), png.count <= WidgetSnapshotUrlSafety.preferredPngMaxBytes {
    let candidate = "data:image/png;base64,\(png.base64EncodedString())"
    if WidgetSnapshotUrlSafety.isSafeSnapshotDataUrl(candidate) { return candidate }
  }
  for quality in [CGFloat(0.84), CGFloat(0.70)] {
    if let jpeg = image.jpegData(compressionQuality: quality) {
      let candidate = "data:image/jpeg;base64,\(jpeg.base64EncodedString())"
      if WidgetSnapshotUrlSafety.isSafeSnapshotDataUrl(candidate) { return candidate }
    }
  }
  let size = image.size
  let longest = max(size.width, size.height)
  guard longest > 0 else { return nil }
  let format = UIGraphicsImageRendererFormat()
  format.scale = 1.0
  format.opaque = false
  for maxEdge in [CGFloat(1024), CGFloat(768), CGFloat(512)] {
    let scale = min(1.0, maxEdge / longest)
    let target = CGSize(
      width: max(1, floor(size.width * scale)),
      height: max(1, floor(size.height * scale))
    )
    let resized = UIGraphicsImageRenderer(size: target, format: format).image { _ in
      image.draw(in: CGRect(origin: .zero, size: target))
    }
    for quality in [CGFloat(0.82), CGFloat(0.62), CGFloat(0.45)] {
      if let jpeg = resized.jpegData(compressionQuality: quality) {
        let candidate = "data:image/jpeg;base64,\(jpeg.base64EncodedString())"
        if WidgetSnapshotUrlSafety.isSafeSnapshotDataUrl(candidate) { return candidate }
      }
    }
  }
  return nil
}
