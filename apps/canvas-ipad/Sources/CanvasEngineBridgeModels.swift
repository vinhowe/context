import Foundation
import SwiftUI
import UIKit

struct ActiveAgentTurnState: Equatable, Sendable {
  let turnId: String
  var opCount: Int
  var undoing: Bool = false
}

/// Pure-Swift copy of a `CanvasFrameView` slice for unit testing `DrawOp` and Slug buffers
/// via `@testable import CanvasIPad` without re-importing `CanvasBridgingHeader.h`.
struct CanvasFrameSnapshot: Sendable {
  let originX: Double
  let originY: Double
  let zoom: Double
  let drawOps: [Float]
  let rects: [Float]
  let ink: [Float]
  let glyphs: [Float]
  let slugCurves: [Float]
  let slugBands: [UInt32]
  let slugEpoch: UInt64
  let imageQuads: [Float]
  let imageAssetsEpoch: UInt64
  let nodeCount: Int
  let canUndo: Bool
  let canRedo: Bool
}

extension PerfHudSnapshot {
  static let empty = PerfHudSnapshot(
    samples: [],
    refreshHz: 120,
    budgetMs: 8.33,
    hitchMsPerSec: 0.0,
    worst1sHitchMsPerSec: 0.0,
    p95InputMs: 0.0,
    lastGpuMs: 0.0,
    peakFrameMs: 0.0,
    stutterCount: 0,
    recentHitches: []
  )
}

enum CanvasToolMode: UInt8, Sendable {
  case select = 0
  case ink = 1
  case eraser = 2
  case hand = 3
  case text = 4
  case lasso = 5
  case section = 6
  case connector = 7
  case card = 8
  case highlighter = 9
  case comment = 10

  var isInkLike: Bool {
    self == .ink || self == .highlighter
  }

  var dockMode: CanvasToolMode {
    self == .highlighter ? .ink : self
  }

  init?(cliName: String) {
    switch cliName.lowercased() {
    case "select": self = .select
    case "ink": self = .ink
    case "highlighter": self = .highlighter
    case "eraser": self = .eraser
    case "hand": self = .hand
    case "text": self = .text
    case "lasso": self = .lasso
    case "section": self = .section
    case "connector": self = .connector
    case "card": self = .card
    case "comment": self = .comment
    default: return nil
    }
  }
}

enum CanvasEraserMode: UInt8, Sendable {
  case vectorSplit = 0
  case wholeStroke = 1
}

extension CanvasActionCheckState {
  var isMixed: Bool { mixed ?? false }
}

/// Perceptual OKLCH color matching `canvas_math::Oklch` and `Shaders.metal`.
struct OklchColor: Codable, Equatable, Hashable, Sendable {
  var l: Float
  var c: Float
  var h: Float
  var a: Float

  init(l: Float, c: Float, h: Float, a: Float = 1.0) {
    self.l = l
    self.c = c
    self.h = h
    self.a = a
  }

  enum CodingKeys: String, CodingKey {
    case l, c, h, a
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    l = try container.decode(Float.self, forKey: .l)
    c = try container.decode(Float.self, forKey: .c)
    h = try container.decode(Float.self, forKey: .h)
    a = try container.decodeIfPresent(Float.self, forKey: .a) ?? 1.0
  }

  private static let darkAdaptFixedL: Float = 0.62
  private static let darkAdaptK: Float = (1.0 - 2.0 * darkAdaptFixedL) / (darkAdaptFixedL * darkAdaptFixedL)

  /// Perceptual light/dark polarity involution matching `canvas_math::Oklch::adapt_for_theme`.
  /// Exact self-inverse with fixed point `L = 0.62`: black (`0`) <-> white (`1`), near-black (`0.145`) <-> off-white (`0.940`).
  func adapted(isDark: Bool) -> OklchColor {
    let clampedL = l.isFinite ? max(0, min(1, l)) : 0
    let clampedC = c.isFinite ? max(0, min(0.5, c)) : 0
    let normH = h.isFinite ? ((h.truncatingRemainder(dividingBy: 360)) + 360).truncatingRemainder(dividingBy: 360) : 0
    let clampedA = a.isFinite ? max(0, min(1, a)) : 1
    guard isDark else {
      return OklchColor(l: clampedL, c: clampedC, h: normH, a: clampedA)
    }
    let denom = 1.0 + Self.darkAdaptK * clampedL
    let invertedL = abs(denom) > 1e-6 ? max(0, min(1, (1.0 - clampedL) / denom)) : max(0, min(1, 1.0 - clampedL))
    return OklchColor(l: invertedL, c: clampedC, h: normH, a: clampedA)
  }

  var swiftUIColor: Color {
    let alpha = Double(max(0, min(1, self.a)))
    let clampedL = l.isFinite ? max(0, min(1, l)) : 0
    let clampedC = c.isFinite ? max(0, min(0.5, c)) : 0
    if clampedC <= 1e-6 || clampedL <= 1e-6 || clampedL >= 1.0 - 1e-6 {
      let s = Double(Self.linearToSrgb(clampedL * clampedL * clampedL))
      return Color(.displayP3, red: s, green: s, blue: s, opacity: alpha)
    }
    let p3 = Self.oklchToLinearP3Clamped(l: clampedL, c: clampedC, h: h)
    return Color(
      .displayP3,
      red: Double(Self.linearToSrgb(p3.0)),
      green: Double(Self.linearToSrgb(p3.1)),
      blue: Double(Self.linearToSrgb(p3.2)),
      opacity: alpha
    )
  }

  static func fromUIColor(_ uiColor: UIColor) -> OklchColor {
    var r: CGFloat = 0
    var g: CGFloat = 0
    var b: CGFloat = 0
    var a: CGFloat = 1
    uiColor.getRed(&r, green: &g, blue: &b, alpha: &a)
    let rExt = extendedSrgbToLinear(Float(r))
    let gExt = extendedSrgbToLinear(Float(g))
    let bExt = extendedSrgbToLinear(Float(b))
    // Clamp strictly inside Display P3 [0, 1] so picked P3 colors retain wide-gamut saturation without HDR overshoot.
    let p3 = linearSrgbToP3(rExt, gExt, bExt)
    let (rLin, gLin, bLin) = linearP3ToSrgb(
      max(0, min(1, p3.0)),
      max(0, min(1, p3.1)),
      max(0, min(1, p3.2))
    )
    let l = cbrtf(max(0, 0.41222147 * rLin + 0.53633254 * gLin + 0.051445993 * bLin))
    let m = cbrtf(max(0, 0.2119035 * rLin + 0.68069955 * gLin + 0.10739696 * bLin))
    let s = cbrtf(max(0, 0.08830246 * rLin + 0.28171884 * gLin + 0.6299787 * bLin))
    let okL = 0.21045426 * l + 0.7936178 * m - 0.004072047 * s
    let okA = 1.9779985 * l - 2.4285922 * m + 0.4505937 * s
    let okB = 0.025904037 * l + 0.78277177 * m - 0.80867577 * s
    let chroma = hypot(okA, okB)
    var hue = atan2(okB, okA) * 57.2957795
    if hue < 0 { hue += 360 }
    return OklchColor(l: max(0, min(1, okL)), c: max(0, min(0.5, chroma)), h: hue)
  }

  private static func oklchToExtendedLinearSrgb(l: Float, c: Float, h: Float) -> (Float, Float, Float) {
    let rad = h * 0.01745329252
    let aOk = c * cos(rad)
    let bOk = c * sin(rad)
    let l_ = l + 0.39633778 * aOk + 0.21580376 * bOk
    let m_ = l - 0.10556135 * aOk - 0.06385417 * bOk
    let s_ = l - 0.08948418 * aOk - 1.2914855 * bOk
    let l3 = l_ * l_ * l_
    let m3 = m_ * m_ * m_
    let s3 = s_ * s_ * s_
    return (
      4.0767417 * l3 - 3.3077116 * m3 + 0.23096994 * s3,
      -1.268438 * l3 + 2.6097574 * m3 - 0.34131938 * s3,
      -0.0041960863 * l3 - 0.7034186 * m3 + 1.7076147 * s3
    )
  }

  private static func linearSrgbToP3(_ r: Float, _ g: Float, _ b: Float) -> (Float, Float, Float) {
    (
      0.82246197 * r + 0.17753803 * g,
      0.03319420 * r + 0.96680580 * g,
      0.01708263 * r + 0.07239744 * g + 0.91051993 * b
    )
  }

  private static func linearP3ToSrgb(_ r: Float, _ g: Float, _ b: Float) -> (Float, Float, Float) {
    (
      1.2249402 * r - 0.22494018 * g,
      -0.04205696 * r + 1.0420570 * g,
      -0.01963755 * r - 0.07863605 * g + 1.0982736 * b
    )
  }

  private static func inUnitCube(_ rgb: (Float, Float, Float)) -> Bool {
    rgb.0 >= 0 && rgb.0 <= 1 && rgb.1 >= 0 && rgb.1 <= 1 && rgb.2 >= 0 && rgb.2 <= 1
  }

  private static func oklchToLinearP3Clamped(l: Float, c: Float, h: Float) -> (Float, Float, Float) {
    let ext = oklchToExtendedLinearSrgb(l: l, c: c, h: h)
    let p3 = linearSrgbToP3(ext.0, ext.1, ext.2)
    if inUnitCube(p3) { return p3 }
    var lo: Float = 0
    var hi: Float = c
    for _ in 0..<12 {
      let mid = 0.5 * (lo + hi)
      let e = oklchToExtendedLinearSrgb(l: l, c: mid, h: h)
      if inUnitCube(linearSrgbToP3(e.0, e.1, e.2)) { lo = mid } else { hi = mid }
    }
    let mapped = oklchToExtendedLinearSrgb(l: l, c: lo, h: h)
    let mappedP3 = linearSrgbToP3(mapped.0, mapped.1, mapped.2)
    return (max(0, min(1, mappedP3.0)), max(0, min(1, mappedP3.1)), max(0, min(1, mappedP3.2)))
  }

  private static func linearToSrgb(_ v: Float) -> Float {
    let clamped = max(0, min(1, v))
    return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * pow(clamped, 1.0 / 2.4) - 0.055
  }

  private static func extendedSrgbToLinear(_ v: Float) -> Float {
    let a = abs(v)
    let lin: Float = a <= 0.04045 ? a / 12.92 : pow((a + 0.055) / 1.055, 2.4)
    return v < 0 ? -lin : lin
  }
}

extension CanvasClientFFI {
  static func encodeJSON<T: Encodable>(_ value: T) -> String? {
    guard let data = try? JSONEncoder().encode(value) else { return nil }
    return String(data: data, encoding: .utf8)
  }

  static func staticCallEncodable<Req: Encodable, Res: Decodable>(
    _ op: String,
    argKey: String,
    _ payload: Req,
    as type: Res.Type = Res.self
  ) -> Res? {
    guard let json = encodeJSON(payload) else { return nil }
    return staticCall(op, [argKey: json], as: type)
  }
}

extension CanvasHandleFFI {
  func callEncodable<Req: Encodable, Res: Decodable>(
    _ op: String,
    argKey: String,
    _ payload: Req,
    as type: Res.Type = Res.self
  ) -> Res? {
    guard let json = CanvasClientFFI.encodeJSON(payload) else { return nil }
    return call(op, [argKey: json], as: type)
  }
}

extension CanvasRenderedWidget {
  var hasHtmlContent: Bool {
    if let h = html_hash, h != 0 { return true }
    guard let raw = html else { return false }
    return !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  func withHtml(_ resolvedHtml: String?) -> CanvasRenderedWidget {
    var copy = self
    copy.html = resolvedHtml
    return copy
  }
}

struct CanvasPendingOcrStroke: Codable, Identifiable, Equatable, Sendable {
  let node_id: String
  let bounds: CanvasScreenRect
  let origin: CanvasScreenPoint
  let base_width: Float
  let abs_points: [CanvasScreenPoint]
  let created_at_ms: Int64
  let ocr_updated_at_ms: Int64?

  var id: String { node_id }
}

struct CanvasInkOcrPayload: Codable, Equatable, Sendable {
  let node_id: String
  let ocr_text: String
  let confidence: Float
  let lang: String?
  let updated_at_ms: Int64
}

enum CanvasMediaLockState: Equatable, Sendable {
  case none
  case unlocked
  case locked
  case mixed

  var boolValue: Bool? {
    switch self {
    case .locked: true
    case .unlocked: false
    case .none, .mixed: nil
    }
  }

  static func resolve(available: Bool, locked: Bool?) -> CanvasMediaLockState {
    guard available else { return .none }
    guard let locked else { return .mixed }
    return locked ? .locked : .unlocked
  }
}

enum CanvasMediaSourceSpec: Encodable, Sendable {
  case image(blob: String, mime: String)
  case pdfPage(blob: String, pageIndex: UInt32)

  private enum CodingKeys: String, CodingKey {
    case kind, blob, mime, page_index
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case .image(let blob, let mime):
      try container.encode("image", forKey: .kind)
      try container.encode(blob, forKey: .blob)
      try container.encode(mime, forKey: .mime)
    case .pdfPage(let blob, let pageIndex):
      try container.encode("pdf_page", forKey: .kind)
      try container.encode(blob, forKey: .blob)
      try container.encode(pageIndex, forKey: .page_index)
    }
  }
}

struct CanvasMediaCreateItem: Encodable, Sendable {
  let source: CanvasMediaSourceSpec
  let width: Double
  let height: Double
  var x: Double? = nil
  var y: Double? = nil
  var is_locked: Bool? = nil
}

struct CanvasMediaCreateRequest: Encodable {
  let items: [CanvasMediaCreateItem]
  let screen_x: Double?
  let screen_y: Double?
  let gap: Double
  let select_created: Bool
}

/// Adaptive canvas surface matching Web `--color-surface`:
/// pure white (`oklch(1 0 0)`) in light mode and elevated charcoal (`oklch(0.205 0 0)`) in dark mode.
enum CanvasSurfaceColors {
  static let cardSurface = Color(
    uiColor: UIColor { traits in
      traits.userInterfaceStyle == .dark ? UIColor(white: 0.13, alpha: 1.0) : .white
    }
  )
}

struct WidgetRefreshKey: Equatable, Sendable {
  let originX: Double
  let originY: Double
  let zoom: Double
  let viewportW: Double
  let viewportH: Double
  let imageAssetsEpoch: UInt64
  let semanticHash: UInt64
  let overlayFlags: UInt32
  let nodeCount: Int
  let hasActiveWidget: Bool
}

private struct FaviconApiResponse: Decodable {
  let host: String
  let sha256: String?
  let mime: String?
}

struct ResolvedFavicon: Sendable {
  let sha256: String
  let mime: String
}

/// Session-scoped site-direct favicon cache fetching `GET /api/favicon?host=<host>` once per host.
actor CanvasFaviconLoader {
  static let shared = CanvasFaviconLoader()

  private var resolved: [String: ResolvedFavicon?] = [:]
  private var inFlight: Set<String> = []

  func cached(for host: String) -> (found: Bool, value: ResolvedFavicon?) {
    if let entry = resolved[host] {
      return (true, entry)
    }
    return (false, nil)
  }

  func fetchIfNeeded(host: String) async -> ResolvedFavicon? {
    if let entry = resolved[host] { return entry }
    if inFlight.contains(host) { return nil }
    inFlight.insert(host)
    defer { inFlight.remove(host) }

    let base = CanvasSyncClient.httpBaseString().trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard let encoded = host.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
      let url = URL(string: "\(base)/api/favicon?host=\(encoded)")
    else {
      resolved[host] = nil
      return nil
    }
    do {
      let (data, resp) = try await URLSession.shared.data(from: url)
      guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
        let decoded = try? JSONDecoder().decode(FaviconApiResponse.self, from: data),
        let sha = decoded.sha256, sha.count == 64,
        let mime = decoded.mime
      else {
        resolved[host] = nil
        return nil
      }
      let entry = ResolvedFavicon(sha256: sha, mime: mime)
      resolved[host] = entry
      return entry
    } catch {
      return nil
    }
  }
}
