import CoreGraphics
import Foundation

/// Normalized `[0..1, 0..1]` UV sub-rect of a widget represented by a clipped live tile texture.
struct LiveWidgetUvRect: Equatable, Sendable, Codable {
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

/// Thin Swift adapter over canonical Rust `canvas-client::live_widget_slice`.
enum LiveWidgetSlicePlanner {
  static let defaultMaxBackingEdgePx: Double = 3072

  private struct PoseWire: Encodable {
    let screen_x: Double
    let screen_y: Double
    let screen_width: Double
    let screen_height: Double
    let zoom: Double
    let rotation_rad: Double
  }

  private struct SliceWire: Codable {
    let world_w: Int
    let world_h: Int
    let crop_x: Int
    let crop_y: Int
    let crop_w: Int
    let crop_h: Int
    let host_w: Int
    let host_h: Int
    let raster_scale: Double
    let uv_rect: LiveWidgetUvRect
    let is_full: Bool

    init(_ s: LiveWidgetSlice) {
      world_w = s.worldW
      world_h = s.worldH
      crop_x = s.cropX
      crop_y = s.cropY
      crop_w = s.cropW
      crop_h = s.cropH
      host_w = s.hostPointW
      host_h = s.hostPointH
      raster_scale = s.rasterScale
      uv_rect = s.uvRect
      is_full = s.isFull
    }

    var swiftSlice: LiveWidgetSlice {
      LiveWidgetSlice(
        worldW: world_w,
        worldH: world_h,
        cropX: crop_x,
        cropY: crop_y,
        cropW: crop_w,
        cropH: crop_h,
        hostPointW: host_w,
        hostPointH: host_h,
        rasterScale: raster_scale,
        uvRect: uv_rect,
        isFull: is_full
      )
    }
  }

  private struct RequestWire: Encodable {
    let widget: PoseWire
    let viewport_w: Double
    let viewport_h: Double
    let dpr: Double
    let camera_moving: Bool
    let previous: SliceWire?
    let max_backing_edge_px: Double
  }

  private static func finite(_ v: Double, fallback: Double) -> Double {
    v.isFinite ? v : fallback
  }

  static func compute(
    pose: LiveWidgetPose,
    viewportSize: CGSize,
    dpr: Double,
    cameraMoving: Bool,
    previous: LiveWidgetSlice? = nil,
    maxBackingEdgePx: Double = defaultMaxBackingEdgePx
  ) -> LiveWidgetSlice {
    let req = RequestWire(
      widget: PoseWire(
        screen_x: finite(pose.screenX, fallback: 0),
        screen_y: finite(pose.screenY, fallback: 0),
        screen_width: finite(pose.screenWidth, fallback: 1),
        screen_height: finite(pose.screenHeight, fallback: 1),
        zoom: finite(pose.zoom, fallback: 1),
        rotation_rad: finite(pose.rotationRad, fallback: 0)
      ),
      viewport_w: finite(Double(viewportSize.width), fallback: 1),
      viewport_h: finite(Double(viewportSize.height), fallback: 1),
      dpr: finite(dpr, fallback: 1),
      camera_moving: cameraMoving,
      previous: previous.map(SliceWire.init),
      max_backing_edge_px: finite(maxBackingEdgePx, fallback: defaultMaxBackingEdgePx)
    )
    if let data = try? JSONEncoder().encode(req),
      let reqJson = String(data: data, encoding: .utf8),
      let raw = CanvasClientFFI.staticCallRaw("compute_live_widget_slice", ["request_json": reqJson]),
      let wire = try? JSONDecoder().decode(SliceWire.self, from: Data(raw.utf8))
    {
      return wire.swiftSlice
    }
    let z = max(0.01, finite(pose.zoom, fallback: 1))
    let worldW = max(1, Int((finite(pose.screenWidth, fallback: 1) / z).rounded()))
    let worldH = max(1, Int((finite(pose.screenHeight, fallback: 1) / z).rounded()))
    return LiveWidgetSlice(
      worldW: worldW,
      worldH: worldH,
      cropX: 0,
      cropY: 0,
      cropW: worldW,
      cropH: worldH,
      hostPointW: worldW,
      hostPointH: worldH,
      rasterScale: 1.0,
      uvRect: .full,
      isFull: true
    )
  }
}
