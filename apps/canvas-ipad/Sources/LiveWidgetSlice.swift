import CoreGraphics
import Foundation

/// Normalized `[0..1, 0..1]` UV sub-rect of a widget represented by a clipped live tile texture.
struct LiveWidgetUvRect: Equatable, Sendable {
  let u0: Double
  let v0: Double
  let u1: Double
  let v1: Double

  static let full = LiveWidgetUvRect(u0: 0, v0: 0, u1: 1, v1: 1)

  var isFull: Bool {
    u0 <= 1e-6 && v0 <= 1e-6 && u1 >= 1.0 - 1e-6 && v1 >= 1.0 - 1e-6
  }

  func approxEquals(_ other: LiveWidgetUvRect) -> Bool {
    abs(u0 - other.u0) < 1e-6
      && abs(v0 - other.v0) < 1e-6
      && abs(u1 - other.u1) < 1e-6
      && abs(v1 - other.v1) < 1e-6
  }

  /// Remap Metal quad `uv_min`/`uv_max` so a slice texture covering `[u0..u1, v0..v1]` renders at its exact sub-region.
  func remapQuadUvs() -> (uMin: Float, vMin: Float, uMax: Float, vMax: Float) {
    let uSpan = max(1e-6, u1 - u0)
    let vSpan = max(1e-6, v1 - v0)
    let uMin = u0 == 0 ? 0.0 : -u0 / uSpan
    let vMin = v0 == 0 ? 0.0 : -v0 / vSpan
    return (
      uMin: Float(uMin),
      vMin: Float(vMin),
      uMax: Float((1.0 - u0) / uSpan),
      vMax: Float((1.0 - v0) / vSpan)
    )
  }

  /// Remap a full-widget UV `[0..1, 0..1]` into this sliced tile's local texture coordinates.
  func remapSampleUv(u: Float, v: Float) -> (Float, Float) {
    let du = u1 - u0
    let dv = v1 - v0
    guard du > 1e-5, dv > 1e-5 else { return (u, v) }
    return (Float((Double(u) - u0) / du), Float((Double(v) - v0) / dv))
  }
}

/// Pure widget pose subset required for viewport-clipped slice projection.
struct LiveWidgetPose: Equatable, Sendable {
  let screenX: Double
  let screenY: Double
  let screenWidth: Double
  let screenHeight: Double
  let zoom: Double
  let rotationRad: Double

  init(
    screenX: Double,
    screenY: Double,
    screenWidth: Double,
    screenHeight: Double,
    zoom: Double,
    rotationRad: Double
  ) {
    self.screenX = screenX
    self.screenY = screenY
    self.screenWidth = screenWidth
    self.screenHeight = screenHeight
    self.zoom = zoom
    self.rotationRad = rotationRad
  }

  init(widget: CanvasRenderedWidget) {
    self.screenX = widget.screen_x
    self.screenY = widget.screen_y
    self.screenWidth = widget.screen_width
    self.screenHeight = widget.screen_height
    self.zoom = widget.zoom
    self.rotationRad = widget.rotation_rad
  }
}

/// Resolved viewport-clipped rasterization slice for an iPad live HTML widget.
struct LiveWidgetSlice: Equatable, Sendable {
  let worldW: Int
  let worldH: Int
  let cropX: Int
  let cropY: Int
  let cropW: Int
  let cropH: Int
  let hostPointW: Int
  let hostPointH: Int
  let rasterScale: Double
  let uvRect: LiveWidgetUvRect
  let isFull: Bool
}

/// Pure viewport-clipped slice & scale calculator for iPad live widgets (parity with Web `live-drawable-slice.ts`).
enum LiveWidgetSlicePlanner {
  static let defaultMaxBackingEdgePx: Double = 3072
  private static let zoomBuckets: [Double] = [1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32]
  private static let maxZoomBucket: Double = 32
  private static let hysteresisRatio: Double = 0.15
  private static let promoteThreshold: Double = 0.85
  private static let overscanFraction: Double = 0.2
  private static let maxOverscanPt: Double = 240
  private static let minOverscanPt: Double = 48

  private struct WorldBounds {
    let minX: Double
    let minY: Double
    let maxX: Double
    let maxY: Double
  }

  private static func computeOverscanPt(vpSpan: Double, z: Double, dpr: Double, maxEdge: Double) -> Double {
    let maxPtSpan = maxEdge / dpr
    let budgetPad = (maxPtSpan - vpSpan - 2.0 * z) * 0.4
    return max(minOverscanPt, min(maxOverscanPt, min(vpSpan * overscanFraction, budgetPad)))
  }

  private static func projectViewportToWidgetWorld(
    pose: LiveWidgetPose,
    worldW: Double,
    worldH: Double,
    rect: CGRect
  ) -> WorldBounds {
    let z = max(0.01, pose.zoom)
    let cx = pose.screenX + pose.screenWidth * 0.5
    let cy = pose.screenY + pose.screenHeight * 0.5
    let cosR = cos(pose.rotationRad)
    let sinR = sin(pose.rotationRad)
    var minX = Double.greatestFiniteMagnitude
    var minY = Double.greatestFiniteMagnitude
    var maxX = -Double.greatestFiniteMagnitude
    var maxY = -Double.greatestFiniteMagnitude
    let xs = [Double(rect.minX), Double(rect.maxX)]
    let ys = [Double(rect.minY), Double(rect.maxY)]
    for px in xs {
      for py in ys {
        let dx = px - cx
        let dy = py - cy
        let wx = (dx * cosR + dy * sinR) / z + worldW * 0.5
        let wy = (-dx * sinR + dy * cosR) / z + worldH * 0.5
        if wx < minX { minX = wx }
        if wx > maxX { maxX = wx }
        if wy < minY { minY = wy }
        if wy > maxY { maxY = wy }
      }
    }
    return WorldBounds(
      minX: max(0.0, min(worldW, minX)),
      minY: max(0.0, min(worldH, minY)),
      maxX: max(0.0, min(worldW, maxX)),
      maxY: max(0.0, min(worldH, maxY))
    )
  }

  private static func pickSliceScale(zoom: Double, maxScale: Double, previous: Double?) -> Double {
    let safeZoom = zoom.isFinite ? zoom : 1.0
    let desired = max(1.0, min(maxScale, safeZoom))
    if let prev = previous, prev >= 1.0, prev <= maxScale {
      if desired >= prev * (1.0 - hysteresisRatio) && desired <= prev * (1.0 + hysteresisRatio) {
        return prev
      }
    }
    var chosen = 1.0
    for bucket in zoomBuckets {
      if bucket > maxScale { break }
      if desired >= bucket * promoteThreshold { chosen = bucket }
    }
    return chosen
  }

  private static func sliceCoversVisible(_ slice: LiveWidgetSlice, visible: WorldBounds) -> Bool {
    let right = Double(slice.cropX) + Double(slice.hostPointW) / slice.rasterScale
    let bottom = Double(slice.cropY) + Double(slice.hostPointH) / slice.rasterScale
    return visible.minX >= Double(slice.cropX) - 0.5
      && visible.maxX <= right + 0.5
      && visible.minY >= Double(slice.cropY) - 0.5
      && visible.maxY <= bottom + 0.5
  }

  private static func makeFullSlice(worldW: Int, worldH: Int, rasterScale: Double) -> LiveWidgetSlice {
    LiveWidgetSlice(
      worldW: worldW,
      worldH: worldH,
      cropX: 0,
      cropY: 0,
      cropW: worldW,
      cropH: worldH,
      hostPointW: max(1, Int((Double(worldW) * rasterScale).rounded())),
      hostPointH: max(1, Int((Double(worldH) * rasterScale).rounded())),
      rasterScale: rasterScale,
      uvRect: .full,
      isFull: true
    )
  }

  private static func makeCroppedSlice(
    worldW: Int,
    worldH: Int,
    bounds: WorldBounds,
    zoom: Double,
    dpr: Double,
    maxEdge: Double,
    prevScale: Double?
  ) -> LiveWidgetSlice {
    let cropX = max(0, min(worldW - 1, Int(floor(bounds.minX))))
    let cropY = max(0, min(worldH - 1, Int(floor(bounds.minY))))
    let cropRight = max(cropX + 1, min(worldW, Int(ceil(bounds.maxX))))
    let cropBottom = max(cropY + 1, min(worldH, Int(ceil(bounds.maxY))))
    let cropW = cropRight - cropX
    let cropH = cropBottom - cropY
    let maxScale = max(1.0, maxEdge / (Double(max(cropW, cropH)) * dpr))
    let rasterScale = pickSliceScale(zoom: zoom, maxScale: maxScale, previous: prevScale)
    let maxHostW = Int((Double(worldW - cropX) * rasterScale).rounded())
    let maxHostH = Int((Double(worldH - cropY) * rasterScale).rounded())
    let hostPointW = min(maxHostW, max(1, Int((Double(cropW) * rasterScale).rounded())))
    let hostPointH = min(maxHostH, max(1, Int((Double(cropH) * rasterScale).rounded())))
    let uvRect = LiveWidgetUvRect(
      u0: Double(cropX) / Double(worldW),
      v0: Double(cropY) / Double(worldH),
      u1: min(1.0, (Double(cropX) + Double(hostPointW) / rasterScale) / Double(worldW)),
      v1: min(1.0, (Double(cropY) + Double(hostPointH) / rasterScale) / Double(worldH))
    )
    return LiveWidgetSlice(
      worldW: worldW,
      worldH: worldH,
      cropX: cropX,
      cropY: cropY,
      cropW: cropW,
      cropH: cropH,
      hostPointW: hostPointW,
      hostPointH: hostPointH,
      rasterScale: rasterScale,
      uvRect: uvRect,
      isFull: uvRect.isFull
    )
  }

  static func compute(
    pose: LiveWidgetPose,
    viewportSize: CGSize,
    dpr: Double,
    cameraMoving: Bool,
    previous: LiveWidgetSlice? = nil,
    maxBackingEdgePx: Double = defaultMaxBackingEdgePx
  ) -> LiveWidgetSlice {
    let z = max(0.01, pose.zoom)
    let worldW = max(1, Int((pose.screenWidth / z).rounded()))
    let worldH = max(1, Int((pose.screenHeight / z).rounded()))
    let safeDpr = max(1.0, dpr.isFinite ? dpr : 1.0)
    let maxEdge = max(256.0, maxBackingEdgePx)
    let vpW = max(1.0, Double(viewportSize.width))
    let vpH = max(1.0, Double(viewportSize.height))
    let visible = projectViewportToWidgetWorld(
      pose: pose,
      worldW: Double(worldW),
      worldH: Double(worldH),
      rect: CGRect(x: 0, y: 0, width: vpW, height: vpH)
    )
    let prev: LiveWidgetSlice? = (previous?.worldW == worldW && previous?.worldH == worldH) ? previous : nil
    if let prev, cameraMoving, sliceCoversVisible(prev, visible: visible) {
      return prev
    }
    let fullMaxScale = max(1.0, maxEdge / (Double(max(worldW, worldH)) * safeDpr))
    let desiredBucket = pickSliceScale(zoom: z, maxScale: maxZoomBucket, previous: prev?.rasterScale)
    if desiredBucket <= fullMaxScale {
      return makeFullSlice(worldW: worldW, worldH: worldH, rasterScale: desiredBucket)
    }
    let padX = computeOverscanPt(vpSpan: vpW, z: z, dpr: safeDpr, maxEdge: maxEdge)
    let padY = computeOverscanPt(vpSpan: vpH, z: z, dpr: safeDpr, maxEdge: maxEdge)
    let overscanned = projectViewportToWidgetWorld(
      pose: pose,
      worldW: Double(worldW),
      worldH: Double(worldH),
      rect: CGRect(x: -padX, y: -padY, width: vpW + padX * 2.0, height: vpH + padY * 2.0)
    )
    if overscanned.maxX <= overscanned.minX || overscanned.maxY <= overscanned.minY {
      return prev ?? makeFullSlice(worldW: worldW, worldH: worldH, rasterScale: min(1.0, fullMaxScale))
    }
    let next = makeCroppedSlice(
      worldW: worldW,
      worldH: worldH,
      bounds: overscanned,
      zoom: z,
      dpr: safeDpr,
      maxEdge: maxEdge,
      prevScale: prev?.rasterScale
    )
    if let prev, !prev.isFull, prev.rasterScale == next.rasterScale, sliceCoversVisible(prev, visible: visible) {
      return prev
    }
    return next
  }
}
