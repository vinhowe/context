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
    return voice == "serif" ? clamped * CGFloat(CanvasCardMetrics.proseSizeAdjust) : clamped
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
}

/// Renders a font-voice label pinned onto a canonical DM Sans 36pt baseline strut so
/// adjacent font choices (`Sans`, `Serif`, `Mono`, `Comic`, `Rounded`) share one crisp
/// alphabetic baseline while all button backgrounds stay aligned at 36pt.
struct BaselineAlignedVoiceLabel: View {
  let voice: String
  let label: String
  var size: CGFloat = 15
  var barHeight: CGFloat = 36

  var body: some View {
    ZStack(alignment: Alignment(horizontal: .center, vertical: .firstTextBaseline)) {
      Text("A")
        .font(CanvasFonts.swiftUIFont(voice: "sans", size: size))
        .fixedSize()
        .hidden()
        .frame(width: 0, height: barHeight)
        .accessibilityHidden(true)
      Text(label)
        .font(CanvasFonts.swiftUIFont(voice: voice, size: size))
    }
  }
}

/// Canonical card typography metrics mirroring Rust `crates/canvas-layout` (`markdown.rs` & `metrics.rs`)
/// so `NativeCardTextView` (editing) and `CardLayoutOverlay` (at rest) share the exact same glyph baselines.
enum CanvasCardMetrics {
  static let cardPadX: Double = 16.0
  static let cardPadY: Double = 14.0
  static let loosePadX: Double = 2.0
  static let loosePadY: Double = 0.0
  static let proseSizeAdjust: Double = 0.504 / 0.475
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
  /// honoring the exact OpenType vertical metrics of the resolved font voice.
  static func baselineFromTop(kind: String, voice: String, fontSize: Double) -> Double {
    let resolved = resolveRunVoice(kind: kind, voice: voice)
    let (asc, desc, adjust): (Double, Double, Double) = switch resolved {
    case "sans": (0.992, 0.310, 1.0)
    case "mono": (1.025, 0.275, 1.0)
    case "sketch": (2160.0 / 2048.0, 697.0 / 2048.0, 1.0)
    case "rounded": (1984.0 / 2048.0, 494.0 / 2048.0, 1.0)
    default: (0.918, 0.335, proseSizeAdjust)
    }
    let effective = fontSize * adjust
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
    let alignment: NSTextAlignment = switch style.align {
    case "center": .center
    case "right": .right
    default: .left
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
