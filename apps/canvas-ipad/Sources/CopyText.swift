import SwiftUI
import UIKit

/// UI copy provenance wrapper mirroring Web `<Copy>` using native iPadOS Dynamic Type scaling:
/// - `status == .draft` renders in metric-matched Comic Relief (`ComicRelief-Regular` / `ComicRelief-Bold` at 0.94x)
/// - `status == .approved` renders in DM Sans (`DMSans9pt-Regular` / `DMSans9pt-SemiBold`)
/// When `review.reviewMode` is active, tapping any `CopyText` opens the inline copy approval & feedback sheet.
struct CopyText: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let id: String
  let fallback: String
  var variant: String? = nil
  var params: [String: String] = [:]
  var textStyle: Font.TextStyle = .body
  var bold: Bool = false
  var monospacedDigits: Bool = false

  private var resolvedEntry: CopyEntry? {
    review?.entry(id: id)
  }

  private var status: CopyStatus {
    resolvedEntry?.status ?? .draft
  }

  private var shownText: String {
    let raw: String
    if let variant, let variantText = resolvedEntry?.variants?[variant] {
      raw = variantText
    } else if let template = resolvedEntry?.template {
      raw = template
    } else {
      raw = fallback
    }
    guard !params.isEmpty else { return raw }
    var out = raw
    for (key, value) in params {
      out = out.replacingOccurrences(of: "{\(key)}", with: value)
    }
    return out
  }

  private var inReviewMode: Bool {
    review?.reviewMode ?? false
  }

  private var resolvedFont: Font {
    let baseSize = Self.basePointSize(for: textStyle)
    let isDraft = status == .draft
    let name: String
    let size: CGFloat
    if isDraft {
      name = bold ? "ComicRelief-Bold" : "ComicRelief-Regular"
      size = baseSize * 0.94
    } else {
      name = bold ? "DMSans9pt-SemiBold" : "DMSans9pt-Regular"
      size = baseSize
    }
    let font: Font
    if UIFont(name: name, size: size) != nil {
      font = .custom(name, size: size, relativeTo: textStyle)
    } else {
      font = .system(textStyle, weight: bold ? .semibold : .regular)
    }
    return monospacedDigits ? font.monospacedDigit() : font
  }

  var body: some View {
    Text(shownText)
      .font(resolvedFont)
      .underline(inReviewMode && status == .draft, pattern: .dot, color: .orange)
      .accessibilityIdentifier("copy:\(id)")
      .highPriorityGesture(
        TapGesture().onEnded {
          review?.selectedCopyId = id
        },
        isEnabled: inReviewMode
      )
  }

  private static func basePointSize(for style: Font.TextStyle) -> CGFloat {
    switch style {
    case .largeTitle: 34
    case .title: 28
    case .title2: 22
    case .title3: 20
    case .headline: 17
    case .body: 17
    case .callout: 16
    case .subheadline: 15
    case .footnote: 13
    case .caption: 12
    case .caption2: 11
    @unknown default: 17
    }
  }
}
