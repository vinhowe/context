import CoreText
import Foundation
import SwiftUI
import UIKit

/// Registers and resolves the 5 curated Canvas typography voices bundled in `Resources/Fonts`:
/// Source Serif Pro (`serif`), DM Sans (`sans`), Allo Friendly (`rounded`), Comic Relief (`sketch`),
/// and IBM Plex Mono (`mono`).
enum CanvasFonts {
  nonisolated(unsafe) private static var registered = false

  static func registerAll() {
    guard !registered else { return }
    registered = true
    let urls = Bundle.main.urls(forResourcesWithExtension: "ttf", subdirectory: nil) ?? []
    for url in urls {
      CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
    }
  }

  private static func postScriptName(voice: String, bold: Bool, italic: Bool) -> String {
    switch voice {
    case "sans":
      if bold && italic { return "DMSans9pt-SemiBoldItalic" }
      if bold { return "DMSans9pt-SemiBold" }
      if italic { return "DMSans9pt-Italic" }
      return "DMSans9pt-Regular"
    case "rounded":
      if italic { return "Allo-Oblique" }
      if bold { return "AlloVariableFriendly-SemiBold" }
      return "AlloVariableFriendly-Regular"
    case "sketch":
      return bold ? "ComicRelief-Bold" : "ComicRelief-Regular"
    case "mono":
      if bold && italic { return "IBMPlexMono-SemiBoldItalic" }
      if bold { return "IBMPlexMono-SemiBold" }
      if italic { return "IBMPlexMono-Italic" }
      return "IBMPlexMono-Regular"
    default:
      if bold && italic { return "SourceSerifPro-SemiBoldIt" }
      if bold { return "SourceSerifPro-SemiBold" }
      if italic { return "SourceSerifPro-It" }
      return "SourceSerifPro-Regular"
    }
  }

  private static func adjustedSize(voice: String, size: CGFloat) -> CGFloat {
    let clamped = max(1.0, size)
    return CGFloat(CanvasCardMetrics.opticalFontSize(voice: voice, nominalSize: Double(clamped)))
  }

  static func uiFont(voice: String, size: CGFloat, bold: Bool = false, italic: Bool = false) -> UIFont {
    let clamped = adjustedSize(voice: voice, size: size)
    let name = postScriptName(voice: voice, bold: bold, italic: italic)
    if let custom = UIFont(name: name, size: clamped) {
      return custom
    }
    let weight: UIFont.Weight = bold ? .semibold : .regular
    return .systemFont(ofSize: clamped, weight: weight)
  }

  static func swiftUIFont(voice: String, size: CGFloat, bold: Bool = false, italic: Bool = false) -> Font {
    let clamped = adjustedSize(voice: voice, size: size)
    let name = postScriptName(voice: voice, bold: bold, italic: italic)
    if UIFont(name: name, size: clamped) != nil {
      return .custom(name, fixedSize: clamped)
    }
    let design: Font.Design = switch voice {
    case "mono": .monospaced
    case "rounded": .rounded
    case "sans": .default
    default: .serif
    }
    let base = Font.system(size: clamped, weight: bold ? .semibold : .regular, design: design)
    return italic ? base.italic() : base
  }

  /// Vertical offset (+y downward, in points) that centers a font's visible
  /// `[baseline .. capHeight]` band inside its UIKit/SwiftUI line box:
  ///   topSlack    = font.ascender - font.capHeight
  ///   bottomSlack = -font.descender   (`UIFont.descender` is negative)
  ///   deltaY      = (bottomSlack - topSlack) * 0.5
  ///
  /// Example (DM Sans): asc = +0.992em, cap = 0.700em, desc = -0.310em ->
  /// topSlack = 0.292em, bottomSlack = 0.310em -> caps sit 0.009em high, so
  /// shifting down by +0.009em centers `[baseline .. capHeight]` symmetrically.
  static func opticalCapTrimOffset(for font: UIFont) -> CGFloat {
    let topSlack = font.ascender - font.capHeight
    let bottomSlack = -font.descender
    return (bottomSlack - topSlack) * 0.5
  }
}

/// SwiftUI counterpart to Web `@utility ui-trim` (`text-box: trim-both cap alphabetic`):
/// optically centers single-line UI chrome text on `[baseline .. capHeight]` using exact
/// `UIFont` metrics so letterforms align symmetrically inside pills and alongside icons/dots.
/// Never apply to multi-line prose, editors, or `.firstTextBaseline`-aligned pairs.
struct OpticalCapTrimModifier: ViewModifier {
  let offsetY: CGFloat

  init(font: UIFont) {
    self.offsetY = CanvasFonts.opticalCapTrimOffset(for: font)
  }

  func body(content: Content) -> some View {
    content.offset(y: offsetY)
  }
}

private struct DynamicOpticalCapTrimModifier: ViewModifier {
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  let textStyle: UIFont.TextStyle
  let weight: UIFont.Weight

  func body(content: Content) -> some View {
    let _ = dynamicTypeSize
    let base = UIFont.preferredFont(forTextStyle: textStyle)
    let font = UIFont.systemFont(ofSize: base.pointSize, weight: weight)
    content.offset(y: CanvasFonts.opticalCapTrimOffset(for: font))
  }
}

extension View {
  /// Optically center single-line chrome text using the exact metrics of a resolved `UIFont`.
  func opticalCapTrim(font: UIFont) -> some View {
    modifier(OpticalCapTrimModifier(font: font))
  }

  /// Optically center single-line chrome text rendered in a bundled Canvas typography voice.
  func opticalCapTrim(voice: String, size: CGFloat, bold: Bool = false) -> some View {
    modifier(OpticalCapTrimModifier(font: CanvasFonts.uiFont(voice: voice, size: size, bold: bold)))
  }

  /// Optically center single-line chrome text rendered in a Dynamic Type system text style.
  func opticalCapTrim(textStyle: UIFont.TextStyle, weight: UIFont.Weight = .regular) -> some View {
    modifier(DynamicOpticalCapTrimModifier(textStyle: textStyle, weight: weight))
  }

  /// Optically center single-line chrome text rendered in a fixed-size system font.
  func opticalCapTrim(systemSize: CGFloat, weight: UIFont.Weight = .regular) -> some View {
    modifier(OpticalCapTrimModifier(font: UIFont.systemFont(ofSize: systemSize, weight: weight)))
  }
}

/// Renders a font-voice label pinned onto a shared, optically cap-centered baseline inside
/// `barHeight` so adjacent font choices (`Sans`, `Serif`, `Mono`, `Comic`, `Rounded`) share
/// one crisp alphabetic baseline while their normalized `[baseline .. capHeight]` band sits
/// optically dead-center vertically.
struct BaselineAlignedVoiceLabel: View {
  let voice: String
  let label: String
  var size: CGFloat = 15
  var barHeight: CGFloat = 36

  private var targetBaselineFromTop: CGFloat {
    let normalizedCapHeight = CGFloat(CanvasCardMetrics.canonicalCapHeight(fontSize: Double(size)))
    return (barHeight + normalizedCapHeight) * 0.5
  }

  var body: some View {
    let targetBaseline = targetBaselineFromTop
    ZStack(alignment: Alignment(horizontal: .center, vertical: .firstTextBaseline)) {
      Color.clear
        .frame(width: 0, height: barHeight)
        .alignmentGuide(.firstTextBaseline) { _ in targetBaseline }
        .accessibilityHidden(true)
      Text(label)
        .font(CanvasFonts.swiftUIFont(voice: voice, size: size))
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: false)
    }
    .frame(height: barHeight)
  }
}

/// Canonical card typography metrics mirroring Rust `crates/canvas-layout` (`markdown.rs` & `metrics.rs`)
/// so `NativeCardTextView` (editing) and Metal GPU rendering (at rest) share the exact same glyph baselines.
enum CanvasCardMetrics {
  static let cardPadX: Double = 16.0
  static let cardPadY: Double = 14.0
  static let loosePadX: Double = 2.0
  static let loosePadY: Double = 0.0
  /// Canonical target x-height ratio matching Rust `canvas_layout::TARGET_X_HEIGHT` and CSS `font-size-adjust: 0.52`.
  static let targetXHeight: Double = 0.52
  static let proseLineHeightEm: Double = 1.4
  static let proseHalfLeadEm: Double = (proseLineHeightEm - 1.0) * 0.5

  struct EditorLayout {
    let font: UIFont
    let insets: UIEdgeInsets
    let lineSpacing: CGFloat
    let alignment: NSTextAlignment
  }

  static func padding(chrome: String) -> (x: Double, y: Double) {
    chrome == "loose" ? (loosePadX, loosePadY) : (cardPadX, cardPadY)
  }

  static func bodyFontSize(for style: CanvasCardStyle) -> Double {
    let raw = style.base_font_size > 0 ? style.base_font_size : 14.0
    return min(128.0, max(10.0, raw))
  }

  /// Exact OpenType `OS/2` `sxHeight / UPM` matching Rust `canvas_layout::voice_x_height`.
  static func voiceXHeight(voice: String) -> Double {
    switch voice {
    case "sans": 504.0 / 1000.0
    case "mono": 516.0 / 1000.0
    case "sketch": 1105.0 / 2048.0
    case "rounded": 1118.0 / 2048.0
    default: 475.0 / 1000.0
    }
  }

  /// Exact OpenType `OS/2` `sCapHeight / UPM` matching Rust `canvas_layout::voice_cap_height`.
  static func voiceCapHeight(voice: String) -> Double {
    switch voice {
    case "sans": 700.0 / 1000.0
    case "mono": 698.0 / 1000.0
    case "sketch": 1554.0 / 2048.0
    case "rounded": 1490.0 / 2048.0
    default: 670.0 / 1000.0
    }
  }

  /// Perceptual font-size scale factor (`targetXHeight / voiceXHeight(voice)`).
  static func voiceScale(voice: String) -> Double {
    targetXHeight / voiceXHeight(voice: voice)
  }

  /// Effective optical font size matching Rust `canvas_layout::optical_font_size`.
  static func opticalFontSize(voice: String, nominalSize: Double) -> Double {
    nominalSize * voiceScale(voice: voice)
  }

  /// Normalized DM Sans cap height at `targetXHeight = 0.52` for optical cap-centering in bar controls.
  static func canonicalCapHeight(fontSize: Double) -> Double {
    opticalFontSize(voice: "sans", nominalSize: fontSize) * voiceCapHeight(voice: "sans")
  }

  /// Resolved font voice matching Rust `canvas_layout::metrics::resolve_run_voice`.
  static func resolveRunVoice(kind: String, voice: String) -> String {
    switch kind {
    case "code", "math_fallback": "mono"
    case "math": "serif"
    case "heading": voice == "serif" ? "sans" : voice
    default: voice
    }
  }

  /// Distance from the top of a Rust `LayoutRun` (CSS `leading-none` box) to its typographic baseline,
  /// honoring the exact OpenType vertical metrics and `targetXHeight = 0.52` scaling of the resolved voice.
  static func baselineFromTop(kind: String, voice: String, fontSize: Double) -> Double {
    let resolved = resolveRunVoice(kind: kind, voice: voice)
    let (asc, desc): (Double, Double) = switch resolved {
    case "sans": (0.992, 0.310)
    case "mono": (1.025, 0.275)
    case "sketch": (2160.0 / 2048.0, 697.0 / 2048.0)
    case "rounded": (1984.0 / 2048.0, 494.0 / 2048.0)
    default: (0.918, 0.335)
    }
    let effective = opticalFontSize(voice: resolved, nominalSize: fontSize)
    return 0.5 * fontSize + 0.5 * (asc - desc) * effective
  }

  /// First-line baseline distance below `padY` in Rust prose layout (`baseline_from_top + 0.20 * fontSize`).
  static func proseFirstLineAscent(voice: String, fontSize: Double) -> Double {
    baselineFromTop(kind: "prose", voice: voice, fontSize: fontSize) + fontSize * proseHalfLeadEm
  }

  /// Baseline-to-baseline pitch between consecutive prose lines in Rust (`1.40 * fontSize`).
  static func proseLinePitch(fontSize: Double) -> Double {
    fontSize * proseLineHeightEm
  }

  /// Compute `UITextView` font, insets, alignment, and `lineSpacing` so Line 0 and every subsequent
  /// line match Rust's canonical baselines identically while empty, typing, and after commit.
  static func editorLayout(style: CanvasCardStyle, zoom: Double) -> EditorLayout {
    let z = max(zoom, 0.01)
    let base = bodyFontSize(for: style)
    let scaledSize = CGFloat(max(1.0, base * z))
    let font = CanvasFonts.uiFont(voice: style.font, size: scaledSize)
    let pad = padding(chrome: style.chrome)
    let targetBaseline0 = CGFloat((pad.y + proseFirstLineAscent(voice: style.font, fontSize: base)) * z)
    let insetTop = targetBaseline0 - font.ascender
    let rustPitch = CGFloat(proseLinePitch(fontSize: base) * z)
    let lineSpacing = max(0, rustPitch - font.lineHeight)
    let alignment: NSTextAlignment = if style.sizing == "auto_width" {
      .left
    } else {
      switch style.align {
      case "center": .center
      case "right": .right
      default: .left
      }
    }
    let insets = UIEdgeInsets(
      top: insetTop,
      left: CGFloat(pad.x * z),
      bottom: CGFloat(pad.y * z),
      right: CGFloat(pad.x * z)
    )
    return EditorLayout(font: font, insets: insets, lineSpacing: lineSpacing, alignment: alignment)
  }

  static func typingAttributes(for layout: EditorLayout) -> [NSAttributedString.Key: Any] {
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = layout.alignment
    paragraph.lineSpacing = layout.lineSpacing
    return [
      .font: layout.font,
      .foregroundColor: UIColor.label,
      .paragraphStyle: paragraph,
    ]
  }
}
