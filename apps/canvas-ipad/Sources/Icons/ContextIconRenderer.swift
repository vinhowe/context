import CoreGraphics
import SwiftUI
import UIKit

/// Pure-Swift OKLCH mean-preserving contrast gain matching Web `Icon.svelte`:
/// lifts alpha first, then OKLCH lightness away from the surface without washing out semantic chroma.
enum ContextIconGain {
  static func apply(to color: UIColor, gain: Float, isDark: Bool) -> UIColor {
    var r: CGFloat = 0
    var g: CGFloat = 0
    var b: CGFloat = 0
    var a: CGFloat = 0
    guard color.getRed(&r, green: &g, blue: &b, alpha: &a), a > 1e-5 else {
      return color
    }
    let alpha = Float(a)
    let surfaceL = isDark ? ContextIconLighting.darkSurfaceL : ContextIconLighting.lightSurfaceL
    let oklch = OklchColor.fromUIColor(color)
    let l = oklch.l
    let c = oklch.c
    let lBoost = surfaceL + (l - surfaceL) * max(1.0, alpha * gain)
    let lOut = min(max(lBoost, min(l, c)), max(l, 1.0 - 1.15 * c))
    let aOut = min(1.0, alpha * gain)
    let boosted = UIColor(OklchColor(l: lOut, c: c, h: oklch.h).swiftUIColor)
    return boosted.withAlphaComponent(CGFloat(aOut))
  }
}

/// Renders canonical 2.5D Studio Icons into cached template alpha masks with exact
/// top-left (36, 28) -> bottom-right (220, 228) Lambertian 3-stop gradients and
/// transparency-layer tier-union + `.destinationOut` punching (zero double-exposure).
enum ContextIconRenderer {
  private final class CacheBox: @unchecked Sendable {
    let storage: NSCache<NSString, UIImage> = {
      let c = NSCache<NSString, UIImage>()
      c.countLimit = 512
      return c
    }()
  }

  private static let cacheBox = CacheBox()
  private static let colorSpace = CGColorSpaceCreateDeviceRGB()

  static func cgPath(for ops: [ContextIconPathOp]) -> CGPath {
    let path = CGMutablePath()
    for op in ops {
      switch op {
      case let .m(x, y):
        path.move(to: CGPoint(x: x, y: y))
      case let .l(x, y):
        path.addLine(to: CGPoint(x: x, y: y))
      case let .c(x1, y1, x2, y2, x, y):
        path.addCurve(to: CGPoint(x: x, y: y), control1: CGPoint(x: x1, y: y1), control2: CGPoint(x: x2, y: y2))
      case .z:
        path.closeSubpath()
      }
    }
    return path
  }

  static func templateUIImage(
    _ name: ContextIconName,
    size: CGFloat = 18,
    strokeWidth: CGFloat = 2,
    displayScale: CGFloat = 2,
    highContrast: Bool = false
  ) -> UIImage {
    let scale = max(1, min(3, displayScale.rounded()))
    let px = max(8, Int((size * scale).rounded()))
    let swTenths = Int((strokeWidth * 10).rounded())
    let key = "\(name.rawValue)-\(px)-\(swTenths)-\(highContrast ? 1 : 0)" as NSString
    if let cached = cacheBox.storage.object(forKey: key) {
      return cached
    }
    let image = renderMaskImage(
      def: ContextIconRegistry.definition(for: name),
      pixelSize: px,
      scale: scale,
      strokeWidth: strokeWidth,
      highContrast: highContrast
    )
    cacheBox.storage.setObject(image, forKey: key)
    return image
  }

  private static func renderMaskImage(
    def: ContextIconDef,
    pixelSize: Int,
    scale: CGFloat,
    strokeWidth: CGFloat,
    highContrast: Bool
  ) -> UIImage {
    let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue
    guard let ctx = CGContext(
      data: nil,
      width: pixelSize,
      height: pixelSize,
      bitsPerComponent: 8,
      bytesPerRow: 0,
      space: colorSpace,
      bitmapInfo: bitmapInfo
    ) else {
      return UIImage()
    }

    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)
    ctx.interpolationQuality = .high

    // Flip Y so CoreGraphics matches SVG top-down 256x256 viewBox.
    let s = CGFloat(pixelSize) / CGFloat(ContextIconLighting.viewBox)
    ctx.translateBy(x: 0, y: CGFloat(pixelSize))
    ctx.scaleBy(x: s, y: -s)

    let scaledStroke = (strokeWidth * (256.0 / 24.0) * 10.0).rounded() / 10.0
    ctx.setLineWidth(scaledStroke)
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)

    // Balance multi-tier icon optical weight relative to Tier-1 baseline (gain = 1.28)
    // while preserving the full Lambertian top-left -> bottom-right studio roll-off.
    let weightBoost = Double(max(1.0, def.gain / 1.28))

    if !def.ribbons.isEmpty {
      drawRibbons(def.ribbons, in: ctx, weightBoost: weightBoost, highContrast: highContrast)
    } else {
      drawTiers(def, in: ctx, weightBoost: weightBoost, highContrast: highContrast)
    }

    guard let cgImage = ctx.makeImage() else { return UIImage() }
    return UIImage(cgImage: cgImage, scale: scale, orientation: .up).withRenderingMode(.alwaysTemplate)
  }

  private static func drawTiers(
    _ def: ContextIconDef,
    in ctx: CGContext,
    weightBoost: Double,
    highContrast: Bool
  ) {
    let bounds = CGRect(x: 0, y: 0, width: 256, height: 256)
    let startPt = CGPoint(x: ContextIconLighting.gradientStartX, y: ContextIconLighting.gradientStartY)
    let endPt = CGPoint(x: ContextIconLighting.gradientEndX, y: ContextIconLighting.gradientEndY)

    // Paint back-to-front: Tier 3 -> Tier 2 -> Tier 1.
    for tier in [3, 2, 1] {
      let tierStrokes = def.strokes.filter { $0.tier == tier }
      let tierDots = def.dots.filter { $0.tier == tier }
      if tierStrokes.isEmpty && tierDots.isEmpty { continue }

      ctx.saveGState()
      ctx.beginTransparencyLayer(in: bounds, auxiliaryInfo: nil)

      // 1. Union all geometry in this tier at solid white (prevents stroke overlap double-exposure).
      ctx.setBlendMode(.normal)
      ctx.setStrokeColor(red: 1, green: 1, blue: 1, alpha: 1)
      ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
      for stroke in tierStrokes {
        ctx.addPath(cgPath(for: stroke.ops))
        ctx.strokePath()
      }
      for dot in tierDots {
        ctx.fillEllipse(in: CGRect(x: dot.cx - dot.r, y: dot.cy - dot.r, width: dot.r * 2, height: dot.r * 2))
      }

      // 2. Punch out every closer tier (tier < current) so rear planes never bleed under front planes.
      let occludingStrokes = def.strokes.filter { $0.tier < tier }
      let occludingDots = def.dots.filter { $0.tier < tier }
      if !occludingStrokes.isEmpty || !occludingDots.isEmpty {
        ctx.setBlendMode(.destinationOut)
        for stroke in occludingStrokes {
          ctx.addPath(cgPath(for: stroke.ops))
          ctx.strokePath()
        }
        for dot in occludingDots {
          ctx.fillEllipse(in: CGRect(x: dot.cx - dot.r, y: dot.cy - dot.r, width: dot.r * 2, height: dot.r * 2))
        }
      }

      // 3. Apply Lambertian 3-stop directional gradient through the unioned tier mask.
      ctx.setBlendMode(.sourceIn)
      if let gradient = makeTierGradient(tier: tier, weightBoost: weightBoost, highContrast: highContrast) {
        ctx.drawLinearGradient(
          gradient,
          start: startPt,
          end: endPt,
          options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
        )
      }

      ctx.endTransparencyLayer()
      ctx.restoreGState()
    }
  }

  private static func drawRibbons(
    _ ribbons: [ContextIconRibbon],
    in ctx: CGContext,
    weightBoost: Double,
    highContrast: Bool
  ) {
    let bounds = CGRect(x: 0, y: 0, width: 256, height: 256)
    for (idx, span) in ribbons.enumerated() {
      ctx.saveGState()
      ctx.beginTransparencyLayer(in: bounds, auxiliaryInfo: nil)

      ctx.setBlendMode(.normal)
      ctx.setStrokeColor(red: 1, green: 1, blue: 1, alpha: 1)
      ctx.addPath(cgPath(for: span.ops))
      ctx.strokePath()

      if idx + 1 < ribbons.count {
        ctx.setBlendMode(.destinationOut)
        for higher in ribbons[(idx + 1)...] {
          ctx.addPath(cgPath(for: higher.ops))
          ctx.strokePath()
        }
      }

      ctx.setBlendMode(.sourceIn)
      let o0 = adjustStop(span.o0, weightBoost: weightBoost, highContrast: highContrast)
      let o1 = adjustStop(span.o1, weightBoost: weightBoost, highContrast: highContrast)
      if abs(o0 - o1) < 0.02 {
        ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: o0)
        ctx.fill(bounds)
      } else {
        let components: [CGFloat] = [1, 1, 1, o0, 1, 1, 1, o1]
        let locations: [CGFloat] = [0, 1]
        if let grad = CGGradient(colorSpace: colorSpace, colorComponents: components, locations: locations, count: 2) {
          ctx.drawLinearGradient(
            grad,
            start: CGPoint(x: span.x1, y: span.y1),
            end: CGPoint(x: span.x2, y: span.y2),
            options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
          )
        }
      }

      ctx.endTransparencyLayer()
      ctx.restoreGState()
    }
  }

  private static func adjustStop(_ value: Double, weightBoost: Double, highContrast: Bool) -> CGFloat {
    var adjusted = min(1.0, value * weightBoost)
    if highContrast {
      adjusted = min(1.0, adjusted + (1.0 - adjusted) * 0.35)
    }
    return CGFloat(adjusted)
  }

  private static func makeTierGradient(tier: Int, weightBoost: Double, highContrast: Bool) -> CGGradient? {
    let stops: (Double, Double, Double) = switch tier {
    case 1: ContextIconLighting.tier1Stops
    case 2: ContextIconLighting.tier2Stops
    default: ContextIconLighting.tier3Stops
    }
    let tierBoost = tier == 1 ? 1.0 : weightBoost
    let s0 = adjustStop(stops.0, weightBoost: tierBoost, highContrast: highContrast)
    let s1 = adjustStop(stops.1, weightBoost: tierBoost, highContrast: highContrast)
    let s2 = adjustStop(stops.2, weightBoost: tierBoost, highContrast: highContrast)
    let components: [CGFloat] = [
      1, 1, 1, s0,
      1, 1, 1, s1,
      1, 1, 1, s2,
    ]
    let locations: [CGFloat] = [0.0, 0.45, 1.0]
    return CGGradient(colorSpace: colorSpace, colorComponents: components, locations: locations, count: 3)
  }
}

/// Canonical 2.5D Studio Icon matching Web `<Icon>` 1:1 in Light Mode, Dark Mode, and High Contrast.
/// Uses native template rendering so SwiftUI `.foregroundStyle`, `.ultraThinMaterial` vibrancy,
/// Dynamic Type, and High Contrast work reliably everywhere with zero shader compile overhead.
struct ContextIcon: View {
  @Environment(\.colorSchemeContrast) private var colorSchemeContrast
  @Environment(\.displayScale) private var displayScale

  let name: ContextIconName
  let baseSize: CGFloat
  let strokeWidth: CGFloat
  let accessibilityLabelText: String?

  @ScaledMetric private var scaledSize: CGFloat

  nonisolated init(
    _ name: ContextIconName,
    size: CGFloat = 16,
    strokeWidth: CGFloat = 2,
    relativeTo textStyle: Font.TextStyle = .body,
    accessibilityLabel: String? = nil
  ) {
    self.name = name
    self.baseSize = size
    self.strokeWidth = strokeWidth
    self.accessibilityLabelText = accessibilityLabel
    _scaledSize = ScaledMetric(wrappedValue: size, relativeTo: textStyle)
  }

  private var resolvedSize: CGFloat {
    min(scaledSize, baseSize * 1.35)
  }

  private var templateImage: UIImage {
    ContextIconRenderer.templateUIImage(
      name,
      size: resolvedSize,
      strokeWidth: strokeWidth,
      displayScale: displayScale,
      highContrast: colorSchemeContrast == .increased
    )
  }

  var body: some View {
    let icon = Image(uiImage: templateImage)
      .resizable()
      .renderingMode(.template)
      .interpolation(.high)
      .frame(width: resolvedSize, height: resolvedSize)

    if let label = accessibilityLabelText {
      icon.accessibilityLabel(label)
    } else {
      icon.accessibilityHidden(true)
    }
  }

  /// Template `UIImage` for native UIKit `UIMenu` actions and SwiftUI `Menu` labels.
  static func uiImage(
    _ name: ContextIconName,
    size: CGFloat = 18,
    strokeWidth: CGFloat = 2,
    displayScale: CGFloat = 2
  ) -> UIImage {
    ContextIconRenderer.templateUIImage(name, size: size, strokeWidth: strokeWidth, displayScale: displayScale)
  }

  /// SwiftUI `Image` backed by the template `UIImage` for use inside SwiftUI `Menu` / `Label` icon slots.
  static func menuImage(_ name: ContextIconName, size: CGFloat = 17, strokeWidth: CGFloat = 2) -> Image {
    Image(uiImage: uiImage(name, size: size, strokeWidth: strokeWidth))
  }
}

/// Drop-in replacement for `Label(title, systemImage:)` inside SwiftUI `Menu`, `.contextMenu`, and `ToolbarItem`.
struct ContextIconLabel: View {
  let title: String
  let icon: ContextIconName
  var size: CGFloat = 17

  init(_ title: String, icon: ContextIconName, size: CGFloat = 17) {
    self.title = title
    self.icon = icon
    self.size = size
  }

  var body: some View {
    Label {
      Text(title)
    } icon: {
      ContextIcon.menuImage(icon, size: size)
    }
  }
}
