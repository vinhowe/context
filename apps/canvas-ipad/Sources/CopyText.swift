import SwiftUI

/// UI copy provenance wrapper mirroring Web `<Copy>`:
/// - `.approved` -> DM Sans (system sans fallback if font isn't registered)
/// - `.draft`    -> Comic Relief (AI-authored copy awaiting explicit user approval)
///
/// Reads live status/text from `ReviewStore` via SwiftUI `@Environment`. When `review.reviewMode`
/// is active, tapping any `CopyText` opens the inline copy approval & feedback sheet.
struct CopyText: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let id: String
  let fallback: String

  private var resolvedEntry: CopyEntry? {
    review?.entry(id: id)
  }

  private var status: CopyStatus {
    resolvedEntry?.status ?? .draft
  }

  private var shownText: String {
    resolvedEntry?.template ?? fallback
  }

  private var inReviewMode: Bool {
    review?.reviewMode ?? false
  }

  var body: some View {
    Text(shownText)
      .font(status == .approved ? .custom("DMSans-Regular", size: 15) : .custom("ComicRelief-Regular", size: 14))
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
