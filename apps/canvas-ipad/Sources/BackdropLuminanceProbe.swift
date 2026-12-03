import CoreGraphics
import Foundation
import Metal
import Observation

/// Zero-stall local backdrop perceptual-lightness estimator for free-floating iPad chrome
/// (1-to-1 port of `apps/canvas-web/src/lib/gpu/backdrop-luminance.ts`).
/// Evaluates a 5-point center-weighted sample in a single coarse-AABB-culled pass over
/// `CanvasFrameView` rects and cached 32x32 image lightness grids (throttled to ~15Hz).
enum BackdropLuminanceProbe {
  static let lumaGridSize = 32
  static let hysteresisHigh: Double = 0.56
  static let hysteresisLow: Double = 0.44
  static let throttleIntervalSec: CFTimeInterval = 0.064

  private static let rectFloats = 12
  private static let quadFloats = 16
  private static let drawOpFloats = 8
  private static let drawOpRect = 0
  private static let drawOpImage = 3

  private static let sampleOffsets: [(x: Float, y: Float, w: Double)] = [
    (0.50, 0.50, 0.36),
    (0.28, 0.28, 0.16),
    (0.72, 0.28, 0.16),
    (0.28, 0.72, 0.16),
    (0.72, 0.72, 0.16),
  ]

  static func resolveAdaptiveObsidian(
    luminance: Double?,
    currentObsidian: Bool,
    isLightTheme: Bool
  ) -> Bool {
    guard let lum = luminance, lum.isFinite else {
      return isLightTheme
    }
    if currentObsidian {
      return lum >= hysteresisLow
    }
    return lum > hysteresisHigh
  }

  private nonisolated static func srgbByteToLinear(_ v: UInt8) -> Double {
    let s = Double(v) / 255.0
    return s <= 0.04045 ? s / 12.92 : pow((s + 0.055) / 1.055, 2.4)
  }

  private nonisolated static func linearRgbToPerceptualL(r: Double, g: Double, b: Double) -> Double {
    let y = max(0.0, 0.2126 * r + 0.7152 * g + 0.0722 * b)
    return min(1.0, cbrt(y))
  }

  /// Downsample a decoded `CGImage` once off-main-thread into a 256-byte perceptual lightness grid.
  nonisolated static func extractLumaGrid(from cgImage: CGImage) -> [UInt8]? {
    let side = lumaGridSize
    let bytesPerRow = side * 4
    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
    var rgba = [UInt8](repeating: 0, count: side * side * 4)
    let ok = rgba.withUnsafeMutableBytes { buf -> Bool in
      guard let base = buf.baseAddress,
        let ctx = CGContext(
          data: base,
          width: side,
          height: side,
          bitsPerComponent: 8,
          bytesPerRow: bytesPerRow,
          space: colorSpace,
          bitmapInfo: bitmapInfo
        )
      else {
        return false
      }
      ctx.interpolationQuality = .low
      ctx.clear(CGRect(x: 0, y: 0, width: side, height: side))
      ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: side, height: side))
      return true
    }
    guard ok else { return nil }

    var grid = [UInt8](repeating: 0, count: side * side)
    for i in 0..<(side * side) {
      let off = i * 4
      let a = Double(rgba[off + 3]) / 255.0
      if a <= 0.001 {
        grid[i] = 0
        continue
      }
      // Un-premultiply before sRGB -> linear lightness conversion.
      let rByte = UInt8(min(255.0, Double(rgba[off]) / a))
      let gByte = UInt8(min(255.0, Double(rgba[off + 1]) / a))
      let bByte = UInt8(min(255.0, Double(rgba[off + 2]) / a))
      let l = linearRgbToPerceptualL(
        r: srgbByteToLinear(rByte),
        g: srgbByteToLinear(gByte),
        b: srgbByteToLinear(bByte)
      )
      grid[i] = UInt8(max(0, min(255, Int((l * a * 255.0).rounded()))))
    }
    return grid
  }

  /// Bilinear lookup into a 16x16 perceptual lightness grid at normalized UV coordinates.
  static func sampleLumaGrid(_ grid: [UInt8], u: Float, v: Float) -> Double {
    let maxIdx = Float(lumaGridSize - 1)
    let gx = max(0, min(1, u)) * maxIdx
    let gy = max(0, min(1, v)) * maxIdx
    let x0 = Int(floor(gx))
    let y0 = Int(floor(gy))
    let x1 = min(lumaGridSize - 1, x0 + 1)
    let y1 = min(lumaGridSize - 1, y0 + 1)
    let fx = Double(gx - Float(x0))
    let fy = Double(gy - Float(y0))
    let g00 = Double(grid[y0 * lumaGridSize + x0])
    let g10 = Double(grid[y0 * lumaGridSize + x1])
    let g01 = Double(grid[y1 * lumaGridSize + x0])
    let g11 = Double(grid[y1 * lumaGridSize + x1])
    let top = g00 + (g10 - g00) * fx
    let bot = g01 + (g11 - g01) * fx
    return (top + (bot - top) * fy) / 255.0
  }

  private static func localUv(
    px: Float,
    py: Float,
    ox: Float,
    oy: Float,
    sw: Float,
    sh: Float,
    rotRad: Float
  ) -> (Float, Float)? {
    guard sw > 0.5, sh > 0.5 else { return nil }
    let dx = px - (ox + sw * 0.5)
    let dy = py - (oy + sh * 0.5)
    let lx: Float
    let ly: Float
    if abs(rotRad) > 1e-4 {
      let c = cos(-rotRad)
      let s = sin(-rotRad)
      lx = dx * c - dy * s
      ly = dx * s + dy * c
    } else {
      lx = dx
      ly = dy
    }
    if abs(lx) > sw * 0.5 || abs(ly) > sh * 0.5 { return nil }
    return (lx / sw + 0.5, ly / sh + 0.5)
  }

  static func estimateLuminance(
    frame: CanvasFrameView,
    isDark: Bool,
    rect: CGRect,
    sampleImageLuma: (_ quadIndex: Int, _ u: Float, _ v: Float) -> Double?
  ) -> Double {
    let baseL: Double = isDark ? 0.165 : 0.985
    guard rect.width > 1, rect.height > 1 else { return baseL }

    let zoom = Float(frame.zoom)
    guard zoom > 1e-4 else { return baseL }

    var px: [Float] = []
    var py: [Float] = []
    px.reserveCapacity(sampleOffsets.count)
    py.reserveCapacity(sampleOffsets.count)
    var minX = Float.greatestFiniteMagnitude
    var minY = Float.greatestFiniteMagnitude
    var maxX = -Float.greatestFiniteMagnitude
    var maxY = -Float.greatestFiniteMagnitude
    for off in sampleOffsets {
      let x = Float(rect.minX) + Float(rect.width) * off.x
      let y = Float(rect.minY) + Float(rect.height) * off.y
      px.append(x)
      py.append(y)
      if x < minX { minX = x }
      if x > maxX { maxX = x }
      if y < minY { minY = y }
      if y > maxY { maxY = y }
    }

    var lums = [Double](repeating: baseL, count: sampleOffsets.count)
    let opCount = Int(frame.draw_op_float_len) / drawOpFloats
    let rectCount = Int(frame.rect_float_len) / rectFloats
    let quadCount = Int(frame.image_quad_float_len) / quadFloats

    guard opCount > 0, let opPtr = frame.draw_op_ptr else { return baseL }

    for opIdx in 0..<opCount {
      let base = opIdx * drawOpFloats
      let kind = Int(opPtr[base].rounded())
      let start = Int(opPtr[base + 1].rounded())
      let count = Int(opPtr[base + 2].rounded())
      let opacity = Double(opPtr[base + 3])
      guard count > 0, opacity > 0.01 else { continue }

      if kind == drawOpRect, let rPtr = frame.rect_ptr {
        let end = min(start + count, rectCount)
        for i in start..<end {
          let rBase = i * rectFloats
          let ox = rPtr[rBase] * zoom
          let oy = rPtr[rBase + 1] * zoom
          let sw = rPtr[rBase + 2] * zoom
          let sh = rPtr[rBase + 3] * zoom
          let rot = rPtr[rBase + 9]
          let strokeMode = rPtr[rBase + 11]
          if strokeMode > 0.5 { continue }
          let pad: Float = abs(rot) > 1e-4 ? hypot(sw, sh) * 0.5 : 0
          if ox + sw + pad < minX || ox - pad > maxX || oy + sh + pad < minY || oy - pad > maxY {
            continue
          }
          let a = Double(rPtr[rBase + 7]) * opacity
          if a <= 0.01 { continue }
          let l = linearRgbToPerceptualL(
            r: Double(rPtr[rBase + 4]),
            g: Double(rPtr[rBase + 5]),
            b: Double(rPtr[rBase + 6])
          )
          for k in 0..<sampleOffsets.count {
            if localUv(px: px[k], py: py[k], ox: ox, oy: oy, sw: sw, sh: sh, rotRad: rot) != nil {
              lums[k] = lums[k] * (1.0 - a) + l * a
            }
          }
        }
      } else if kind == drawOpImage, let qPtr = frame.image_quad_ptr {
        let end = min(start + count, quadCount)
        for i in start..<end {
          let qBase = i * quadFloats
          let ox = qPtr[qBase] * zoom
          let oy = qPtr[qBase + 1] * zoom
          let sw = qPtr[qBase + 2] * zoom
          let sh = qPtr[qBase + 3] * zoom
          let rot = qPtr[qBase + 8]
          let pad: Float = abs(rot) > 1e-4 ? hypot(sw, sh) * 0.5 : 0
          if ox + sw + pad < minX || ox - pad > maxX || oy + sh + pad < minY || oy - pad > maxY {
            continue
          }
          let uvMinX = qPtr[qBase + 4]
          let uvMinY = qPtr[qBase + 5]
          let uvMaxX = qPtr[qBase + 6]
          let uvMaxY = qPtr[qBase + 7]
          let tintA = Double(qPtr[qBase + 15]) * opacity
          if tintA <= 0.01 { continue }
          for k in 0..<sampleOffsets.count {
            if let (lu, lv) = localUv(px: px[k], py: py[k], ox: ox, oy: oy, sw: sw, sh: sh, rotRad: rot) {
              let u = uvMinX + (uvMaxX - uvMinX) * lu
              let v = uvMinY + (uvMaxY - uvMinY) * lv
              if let imgL = sampleImageLuma(i, u, v) {
                lums[k] = lums[k] * (1.0 - tintA) + imgL * tintA
              }
            }
          }
        }
      }
    }

    var weighted = 0.0
    for k in 0..<sampleOffsets.count {
      weighted += lums[k] * sampleOffsets[k].w
    }
    return weighted
  }
}

/// Thread-safe side table mapping uploaded `MTLTexture` instances to their 256-byte perceptual luma grid.
final class TextureLumaCache: @unchecked Sendable {
  static let shared = TextureLumaCache()

  private let lock = NSLock()
  private var grids: [ObjectIdentifier: [UInt8]] = [:]

  nonisolated func store(_ grid: [UInt8], for texture: MTLTexture) {
    let key = ObjectIdentifier(texture)
    lock.lock()
    grids[key] = grid
    lock.unlock()
  }

  nonisolated func grid(for texture: MTLTexture) -> [UInt8]? {
    let key = ObjectIdentifier(texture)
    lock.lock()
    let val = grids[key]
    lock.unlock()
    return val
  }

  nonisolated func remove(for texture: MTLTexture) {
    let key = ObjectIdentifier(texture)
    lock.lock()
    grids.removeValue(forKey: key)
    lock.unlock()
  }

  nonisolated func removeAll() {
    lock.lock()
    grids.removeAll()
    lock.unlock()
  }
}

/// Observable per-bridge backdrop lightness state + ~15Hz throttled sampler with trailing settle flush.
@MainActor
@Observable
final class LogoBackdropState {
  var luminance: Double? = nil
  @ObservationIgnored var screenRect: CGRect = CGRect(x: 16, y: 12, width: 42, height: 42)
  @ObservationIgnored private var lastSampleTime: CFTimeInterval = 0
  @ObservationIgnored private var lastIsDark: Bool? = nil
  @ObservationIgnored private var resolvedObsidian: Bool? = nil
  @ObservationIgnored private var wasInteracting: Bool = false
  @ObservationIgnored private var trailingTask: Task<Void, Never>? = nil

  func cancelTrailing() {
    trailingTask?.cancel()
    trailingTask = nil
  }

  func sampleIfDue(
    now: CFTimeInterval,
    frame: CanvasFrameView,
    isDark: Bool,
    imagePass: MetalImagePass,
    isInteracting: Bool = false,
    onTrailingSample: (@MainActor () -> Void)? = nil
  ) {
    let interactionEnded = wasInteracting && !isInteracting
    wasInteracting = isInteracting
    let themeChanged = lastIsDark != isDark
    let elapsed = now - lastSampleTime
    if !themeChanged && !interactionEnded && elapsed < BackdropLuminanceProbe.throttleIntervalSec {
      if trailingTask == nil, let onTrailingSample {
        let waitNs = UInt64(max(0.004, BackdropLuminanceProbe.throttleIntervalSec - elapsed) * 1_000_000_000)
        trailingTask = Task { @MainActor [weak self] in
          try? await Task.sleep(nanoseconds: waitNs)
          guard let self, !Task.isCancelled else { return }
          self.trailingTask = nil
          onTrailingSample()
        }
      }
      return
    }
    cancelTrailing()
    lastSampleTime = now
    lastIsDark = isDark
    guard screenRect.width > 1, screenRect.height > 1 else { return }
    let lum = BackdropLuminanceProbe.estimateLuminance(
      frame: frame,
      isDark: isDark,
      rect: screenRect
    ) { quadIdx, u, v in
      imagePass.sampleQuadLuma(quadIndex: quadIdx, u: u, v: v)
    }
    publishEvaluatedLuminance(lum, isDark: isDark, themeChanged: themeChanged, isInteracting: isInteracting)
  }

  /// Publish a newly computed luminance; during active drags only write `@Observable var luminance`
  /// when Porcelain <-> Obsidian polarity actually flips so SwiftUI does zero redundant redraws.
  func publishEvaluatedLuminance(
    _ lum: Double,
    isDark: Bool,
    themeChanged: Bool,
    isInteracting: Bool
  ) {
    let prevObsidian = resolvedObsidian ?? !isDark
    let nextObsidian = BackdropLuminanceProbe.resolveAdaptiveObsidian(
      luminance: lum,
      currentObsidian: prevObsidian,
      isLightTheme: !isDark
    )
    let polarityFlipped = resolvedObsidian != nextObsidian
    resolvedObsidian = nextObsidian
    if isInteracting {
      guard polarityFlipped || themeChanged || luminance == nil else { return }
      luminance = lum
      return
    }
    if let prev = luminance, abs(prev - lum) < 0.015, !themeChanged, !polarityFlipped {
      return
    }
    luminance = lum
  }
}

@MainActor
private enum LogoBackdropRegistry {
  private static var states: [ObjectIdentifier: WeakEntry] = [:]

  private final class WeakEntry {
    weak var bridge: CanvasEngineBridge?
    let state: LogoBackdropState
    init(bridge: CanvasEngineBridge, state: LogoBackdropState) {
      self.bridge = bridge
      self.state = state
    }
  }

  static func state(for bridge: CanvasEngineBridge) -> LogoBackdropState {
    let id = ObjectIdentifier(bridge)
    if let existing = states[id], existing.bridge != nil {
      return existing.state
    }
    states = states.filter { $0.value.bridge != nil }
    let created = LogoBackdropState()
    states[id] = WeakEntry(bridge: bridge, state: created)
    return created
  }
}

extension CanvasEngineBridge {
  var logoBackdrop: LogoBackdropState {
    LogoBackdropRegistry.state(for: self)
  }
}

extension MetalImagePass {
  /// Zero-stall perceptual lightness lookup for a prepared image quad at normalized UV coordinates.
  func sampleQuadLuma(quadIndex: Int, u: Float, v: Float) -> Double? {
    guard quadIndex >= 0, quadIndex < resolvedTextures.count else { return nil }
    let tex = resolvedTextures[quadIndex]
    guard let grid = TextureLumaCache.shared.grid(for: tex) else { return nil }
    var sampleU = u
    var sampleV = v
    if quadIndex < resolvedUvRects.count, let uvRect = resolvedUvRects[quadIndex], !uvRect.isFull {
      (sampleU, sampleV) = uvRect.remapSampleUv(u: u, v: v)
    }
    return BackdropLuminanceProbe.sampleLumaGrid(grid, u: sampleU, v: sampleV)
  }
}
