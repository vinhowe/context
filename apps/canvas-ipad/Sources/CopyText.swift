import SwiftUI

enum CopyStatus: String {
  case draft
  case approved
}

/// UI copy provenance wrapper mirroring Web `<Copy>`:
/// - `.approved` -> DM Sans
/// - `.draft`    -> Comic Relief (AI-authored copy awaiting explicit user approval)
struct CopyText: View {
  let id: String
  let fallback: String
  let status: CopyStatus
  let reviewMode: Bool

  var body: some View {
    Text(fallback)
      .font(status == .approved ? .custom("DMSans-Regular", size: 15) : .custom("ComicRelief-Regular", size: 14))
      .underline(reviewMode && status == .draft, pattern: .dot, color: .orange)
      .accessibilityIdentifier("copy:\(id)")
  }
}
