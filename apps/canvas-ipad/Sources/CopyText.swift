import SwiftUI
import UIKit

/// UI copy provenance wrapper mirroring Web `<Copy>` using native iPadOS Dynamic Type scaling:
/// - Always renders in DM Sans (`DMSans9pt-Regular` / `DMSans9pt-SemiBold`) with identical metrics
/// - `status == .draft` is marked with a dotted amber underline
/// - `status == .approved` renders plain with no decoration
struct CopyText: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  let id: String
  let fallback: String
  var variant: String? = nil
  var params: [String: String] = [:]
  var textStyle: Font.TextStyle = .body
  var bold: Bool = false
  var monospacedDigits: Bool = false
  var opticalCapTrim: Bool = false
  var exposeAccessibilityIdentifier: Bool = true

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

  private var resolvedFontDescriptor: (name: String, baseSize: CGFloat) {
    let baseSize = Self.basePointSize(for: textStyle)
    return (bold ? "DMSans9pt-SemiBold" : "DMSans9pt-Regular", baseSize)
  }

  private var resolvedFont: Font {
    let descriptor = resolvedFontDescriptor
    let font: Font
    if UIFont(name: descriptor.name, size: descriptor.baseSize) != nil {
      font = .custom(descriptor.name, size: descriptor.baseSize, relativeTo: textStyle)
    } else {
      font = .system(textStyle, weight: bold ? .semibold : .regular)
    }
    return monospacedDigits ? font.monospacedDigit() : font
  }

  private var resolvedUIFont: UIFont {
    let _ = dynamicTypeSize
    let descriptor = resolvedFontDescriptor
    let uiStyle = Self.uiTextStyle(for: textStyle)
    let metrics = UIFontMetrics(forTextStyle: uiStyle)
    if let custom = UIFont(name: descriptor.name, size: descriptor.baseSize) {
      return metrics.scaledFont(for: custom)
    }
    let preferred = UIFont.preferredFont(forTextStyle: uiStyle)
    return UIFont.systemFont(ofSize: preferred.pointSize, weight: bold ? .semibold : .regular)
  }

  var body: some View {
    Text(shownText)
      .font(resolvedFont)
      .offset(y: opticalCapTrim ? CanvasFonts.opticalCapTrimOffset(for: resolvedUIFont) : 0)
      .underline(status == .draft, pattern: .dot, color: .orange)
      .modifier(OptionalAccessibilityIdentifier(identifier: exposeAccessibilityIdentifier ? "copy:\(id)" : nil))
  }

  private static func uiTextStyle(for style: Font.TextStyle) -> UIFont.TextStyle {
    switch style {
    case .largeTitle: .largeTitle
    case .title: .title1
    case .title2: .title2
    case .title3: .title3
    case .headline: .headline
    case .body: .body
    case .callout: .callout
    case .subheadline: .subheadline
    case .footnote: .footnote
    case .caption: .caption1
    case .caption2: .caption2
    @unknown default: .body
    }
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

/// Static lookup for accessibility/tooltip labels backed by the bundled `Catalog.json`.
enum CanvasCopy {
  private static let entries: [String: CopyEntry] = {
    guard let url = Bundle.main.url(forResource: "Catalog", withExtension: "json"),
      let data = try? Data(contentsOf: url),
      let decoded = try? JSONDecoder().decode([String: CopyEntry].self, from: data)
    else { return [:] }
    return decoded
  }()

  static func text(_ id: String) -> String {
    entries[id]?.template ?? id
  }
}

private struct OptionalAccessibilityIdentifier: ViewModifier {
  let identifier: String?

  func body(content: Content) -> some View {
    if let identifier {
      content.accessibilityIdentifier(identifier)
    } else {
      content
    }
  }
}
