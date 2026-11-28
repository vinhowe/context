import SwiftUI

/// UI copy provenance wrapper mirroring Web `<Copy>` using native iPadOS Dynamic Type sizing.
/// Reads live status/text from `ReviewStore` via SwiftUI `@Environment`. When `review.reviewMode`
/// is active, tapping any `CopyText` opens the inline copy approval & feedback sheet.
struct CopyText: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let id: String
  let fallback: String
  var textStyle: Font.TextStyle = .body
  var params: [String: String] = [:]

  private var resolvedEntry: CopyEntry? {
    review?.entry(id: id)
  }

  private var status: CopyStatus {
    resolvedEntry?.status ?? .draft
  }

  private var shownText: String {
    let template = resolvedEntry?.template ?? fallback
    return ReviewStore.interpolate(template, params: params)
  }

  private var inReviewMode: Bool {
    review?.reviewMode ?? false
  }

  var body: some View {
    Text(shownText)
      .font(.system(textStyle))
      .underline(inReviewMode && status == .draft, pattern: .dot, color: .orange)
      .accessibilityIdentifier("copy:\(id)")
      .highPriorityGesture(
        TapGesture().onEnded {
          review?.selectedCopyId = id
        },
        isEnabled: inReviewMode
      )
  }
}
