import Foundation
import simd

/// Exact 5-loop Context icon 3D Bezier curve matching `apps/canvas-web/src/lib/gpu/context-logo-3d-asset.ts`
/// and `render_final_icon.py` (outer-only squash compensation, -20 deg tilt, woven Z crossing wave).
enum ContextLogo3DMesh {
  private static let loops = 5
  private static let segmentsPerLobe = 12
  private static let totalSegments = loops * segmentsPerLobe
  private static let chunkSize = 6
  private static let center: Float = 50.0

  private static let iconSize: Float = 35.75
  private static let iconDepth: Float = 0.305
  private static let iconWidth: Float = 0.86
  private static let iconHalfWeight: Float = 4.0
  private static let iconSquash: Float = 0.9
  private static let iconTiltRad: Float = -20.0 * .pi / 180.0
  private static let tiltCos: Float = cos(iconTiltRad)
  private static let tiltSin: Float = sin(iconTiltRad)

  private static let fillScale: Float = 43.0 / (iconSize + iconHalfWeight)
  private static let tubeRadius: Float = iconHalfWeight * fillScale
  private static let zAmp: Float = 4.65

  private static func sampleCurve(_ t: Float) -> SIMD3<Float> {
    let th = t - .pi * 0.5
    let phi = Float(loops) * t
    let dep = iconSize * iconDepth
    let ringR = iconSize - dep
    let cu = cos(th)
    let su = sin(th)
    let a = cos(phi) * dep
    let b = sin(phi) * dep * iconWidth
    let outerBlend = 0.5 * (1.0 + cos(phi))
    let sqEff = 1.0 + (iconSquash - 1.0) * outerBlend
    let sx = ringR * cu + a * cu - b * su
    let sy = (ringR * su + a * su + b * cu) * sqEff
    let x = center + (sx * tiltCos - sy * tiltSin) * fillScale
    let y = center + (sx * tiltSin + sy * tiltCos) * fillScale
    let z = zAmp * sin(phi)
    return SIMD3<Float>(x, y, z)
  }

  private static func toArray(_ v: SIMD3<Float>) -> [Float] {
    [v.x, v.y, v.z]
  }

  private static func buildChunkBounds(
    beziers: [ToolbarBezierSegment],
    start: Int,
    count: Int
  ) -> ToolbarBezierChunk {
    var bmin = SIMD3<Float>(repeating: .greatestFiniteMagnitude)
    var bmax = SIMD3<Float>(repeating: -.greatestFiniteMagnitude)
    for i in start..<(start + count) where i < beziers.count {
      let seg = beziers[i]
      let pad = SIMD3<Float>(repeating: seg.r + 0.5)
      for pt in [seg.aVec, seg.bVec, seg.cVec] {
        bmin = simd_min(bmin, pt - pad)
        bmax = simd_max(bmax, pt + pad)
      }
    }
    return ToolbarBezierChunk(bmin: toArray(bmin), bmax: toArray(bmax), start: start, count: count)
  }

  static func buildAsset() -> ToolbarIconsAsset {
    var ctrl: [SIMD3<Float>] = []
    ctrl.reserveCapacity(totalSegments)
    for i in 0..<totalSegments {
      let t = (Float(i) / Float(totalSegments)) * Float.pi * 2.0
      ctrl.append(sampleCurve(t))
    }

    var beziers: [ToolbarBezierSegment] = []
    beziers.reserveCapacity(totalSegments)
    for i in 0..<totalSegments {
      let prev = ctrl[(i + totalSegments - 1) % totalSegments]
      let curr = ctrl[i]
      let next = ctrl[(i + 1) % totalSegments]
      let a = (prev + curr) * 0.5
      let c = (curr + next) * 0.5
      beziers.append(
        ToolbarBezierSegment(A: toArray(a), B: toArray(curr), C: toArray(c), r: tubeRadius)
      )
    }

    var chunks: [ToolbarBezierChunk] = []
    var start = 0
    while start < beziers.count {
      let count = min(chunkSize, beziers.count - start)
      chunks.append(buildChunkBounds(beziers: beziers, start: start, count: count))
      start += chunkSize
    }

    let meta = ToolbarIconMeta(
      id: "context-logo",
      name: "Context",
      shortcut: "",
      bezStart: 0,
      bezCount: beziers.count,
      chunkStart: 0,
      chunkCount: chunks.count,
      rEst: tubeRadius
    )
    return ToolbarIconsAsset(icons: [meta], chunks: chunks, beziers: beziers)
  }
}
