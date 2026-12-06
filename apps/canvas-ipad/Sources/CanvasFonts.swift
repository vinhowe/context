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

/// Canonical card typography metrics hydrated from Rust `STYLE_SCHEMA` (`canvas_style_schema_json`)
/// so `NativeCardTextView` (editing) and Metal GPU rendering (at rest) share the exact same glyph baselines.
enum CanvasCardMetrics {
  static let cardPadX: Double = 16.0
  static let cardPadY: Double = 14.0
  static let loosePadX: Double = 2.0
  static let loosePadY: Double = 0.0
  /// Canonical target x-height ratio hydrated from Rust `canvas_layout::TARGET_X_HEIGHT`.
  static var targetXHeight: Double { CanvasStyleSchema.shared.target_x_height }
  static var proseLineHeightEm: Double { CanvasStyleSchema.shared.prose_line_height_em }
  static var proseHalfLeadEm: Double { (proseLineHeightEm - 1.0) * 0.5 }

  struct EditorLayout {
    let font: UIFont
    let insets: UIEdgeInsets
    let lineSpacing: CGFloat
    let alignment: NSTextAlignment
  }

  static func padding(chrome: String, shape: String = "rect", worldWidth: Double? = nil) -> (x: Double, y: Double) {
    let spec = CanvasStyleSchema.shared.card_shape_padding
    let pair = { (arr: [Double]?, fallback: (Double, Double)) -> (Double, Double) in
      guard let arr, arr.count >= 2 else { return fallback }
      return (arr[0], arr[1])
    }
    if chrome == "loose" { return pair(spec?.loose, (loosePadX, loosePadY)) }
    let base: (Double, Double) = switch shape {
    case "ellipse": pair(spec?.ellipse, (28.0, 22.0))
    case "diamond": pair(spec?.diamond, (36.0, 28.0))
    default: pair(spec?.rect, (cardPadX, cardPadY))
    }
    guard let w = worldWidth, w.isFinite, w > 0 else { return base }
    let ratio = spec?.narrow_pad_x_ratio ?? 0.22
    return (min(base.0, max(4.0, w * ratio)), base.1)
  }

  static func bodyFontSize(for style: CanvasCardStyle) -> Double {
    let schema = CanvasStyleSchema.shared
    let raw = style.base_font_size > 0 ? style.base_font_size : 14.0
    return min(schema.text_font_size_max_px, max(schema.text_font_size_min_px, raw))
  }

  private static func voiceSpec(for voice: String) -> CanvasStyleSchema.VoiceSpec? {
    let schema = CanvasStyleSchema.shared
    return schema.voice(voice) ?? schema.voice("serif") ?? schema.voices.first
  }

  /// Exact OpenType `OS/2` `sxHeight / UPM` hydrated from Rust `canvas_layout::VOICE_SPECS`.
  static func voiceXHeight(voice: String) -> Double {
    voiceSpec(for: voice)?.x_height ?? (475.0 / 1000.0)
  }

  /// Exact OpenType `OS/2` `sCapHeight / UPM` hydrated from Rust `canvas_layout::VOICE_SPECS`.
  static func voiceCapHeight(voice: String) -> Double {
    voiceSpec(for: voice)?.cap_height ?? (670.0 / 1000.0)
  }

  /// Perceptual font-size scale factor (`targetXHeight / voiceXHeight(voice)`).
  static func voiceScale(voice: String) -> Double {
    targetXHeight / voiceXHeight(voice: voice)
  }

  /// Effective optical font size matching Rust `canvas_layout::optical_font_size`.
  static func opticalFontSize(voice: String, nominalSize: Double) -> Double {
    nominalSize * voiceScale(voice: voice)
  }

  /// Normalized DM Sans cap height at `targetXHeight` for optical cap-centering in bar controls.
  static func canonicalCapHeight(fontSize: Double) -> Double {
    opticalFontSize(voice: "sans", nominalSize: fontSize) * voiceCapHeight(voice: "sans")
  }

  /// Distance from the top of a Rust prose `LayoutRun` (CSS `leading-none` box) to its baseline,
  /// honoring the exact OpenType vertical metrics and `targetXHeight` scaling hydrated from Rust.
  static func proseBaselineFromTop(voice: String, fontSize: Double) -> Double {
    let spec = voiceSpec(for: voice)
    let asc = spec?.ascent ?? 0.918
    let desc = spec?.descent ?? 0.335
    let effective = opticalFontSize(voice: voice, nominalSize: fontSize)
    return 0.5 * fontSize + 0.5 * (asc - desc) * effective
  }

  /// First-line baseline distance below `padY` in Rust prose layout (`proseBaselineFromTop + halfLead`).
  static func proseFirstLineAscent(voice: String, fontSize: Double) -> Double {
    proseBaselineFromTop(voice: voice, fontSize: fontSize) + fontSize * proseHalfLeadEm
  }

  /// Baseline-to-baseline pitch between consecutive prose lines in Rust (`1.40 * fontSize`).
  static func proseLinePitch(fontSize: Double) -> Double {
    fontSize * proseLineHeightEm
  }

  /// Compute `UITextView` font, insets, alignment, and `lineSpacing` so Line 0 and every subsequent
  /// line match Rust's canonical baselines identically while empty, typing, and after commit.
  static func editorLayout(style: CanvasCardStyle, zoom: Double, worldWidth: Double? = nil) -> EditorLayout {
    let z = max(zoom, 0.01)
    let base = bodyFontSize(for: style)
    let scaledSize = CGFloat(max(1.0, base * z))
    let font = CanvasFonts.uiFont(voice: style.font, size: scaledSize)
    let pad = padding(chrome: style.chrome, shape: style.shape, worldWidth: worldWidth)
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
