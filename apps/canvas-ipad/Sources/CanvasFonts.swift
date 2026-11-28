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

  static func uiFont(voice: String, size: CGFloat, bold: Bool = false, italic: Bool = false) -> UIFont {
    let clamped = max(1.0, size)
    let name = postScriptName(voice: voice, bold: bold, italic: italic)
    if let custom = UIFont(name: name, size: clamped) {
      return custom
    }
    let weight: UIFont.Weight = bold ? .semibold : .regular
    return .systemFont(ofSize: clamped, weight: weight)
  }

  static func swiftUIFont(voice: String, size: CGFloat, bold: Bool = false, italic: Bool = false) -> Font {
    let clamped = max(1.0, size)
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
