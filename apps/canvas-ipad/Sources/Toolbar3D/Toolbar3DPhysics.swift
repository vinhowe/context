import CoreGraphics
import Foundation

/// Approved interactive feel constants matching `crates/canvas-client/src/toolbar_3d.rs`.
enum Toolbar3DConstants {
  static let maxTiltRad: Float = 25.0 * .pi / 180.0
  static let lightFollow: Float = 0.65
  static let perspFactor: Float = tan((14.0 * .pi / 180.0) * 0.5)
  static let shadowOpacity: Float = 1.0
  static let shadowSoftness: Float = 5.0
  static let shadowSpringK: Float = 240.0
  static let shadowSpringD: Float = 2.0 * sqrt(240.0)
  static let shadowAtlasSize: Int = 512
  static let shadowAtlasGrid: Int = 4

  private static let baseAng: Float = -112.0 * .pi / 180.0
  static let baseLx: Float = cos(baseAng) * 0.66
  static let baseLy: Float = sin(baseAng) * 0.66
  static let baseLz: Float = 0.75
  static let fixShLx: Float = 0.0
  static let fixShLy: Float = -0.56
}

struct ToolbarSpringAxis: Sendable {
  var v: Float
  var vel: Float = 0
}

struct ToolbarSpringParams: Sendable {
  let k: Float
  let d: Float
  let epsV: Float
  let epsVel: Float
}

struct ToolbarIconSpring: Sendable {
  var rx = ToolbarSpringAxis(v: 0)
  var ry = ToolbarSpringAxis(v: 0)
  var lift = ToolbarSpringAxis(v: 0)
  var press = ToolbarSpringAxis(v: 0)
  var yOff = ToolbarSpringAxis(v: 0)
  var scale = ToolbarSpringAxis(v: 0.96)
  var shLx = ToolbarSpringAxis(v: Toolbar3DConstants.fixShLx)
  var shLy = ToolbarSpringAxis(v: Toolbar3DConstants.fixShLy)
  var inv = ToolbarSpringAxis(v: 0)
  var awake = ToolbarSpringAxis(v: 0.35)
  var pressed = false

  mutating func snapActiveInitial() {
    lift.v = 0.16
    yOff.v = 0.0
    scale.v = 1.02
    inv.v = 1.0
    awake.v = 1.0
  }

  mutating func snapIdleInitial() {
    lift.v = 0.0
    yOff.v = 0.0
    scale.v = 0.96
    inv.v = 0.0
    awake.v = 0.0
  }
}

struct ToolbarButtonMetric: Sendable, Equatable {
  let cx: Float
  let cy: Float
  let quadSz: Float
  let dockCx: Float
  let dockCy: Float
  let size: Float
}

struct ToolbarPointerState: Sendable {
  let pointerX: Float
  let pointerY: Float
  let pointerNear: Bool
  let activeIdx: Int
  let hoverIdx: Int
  let canvasPtW: Float
  let canvasPtH: Float
  let canvasPxW: Float
  let reduceMotion: Bool
}

/// Zero-allocation Swift adapter over Rust `canvas-client::toolbar_3d::step_and_pack_toolbar_icon_flat`.
enum Toolbar3DPhysics {
  static func stepAndPackIcon(
    index: Int,
    icon: ToolbarIconMeta,
    spring sp: inout ToolbarIconSpring,
    metric br: ToolbarButtonMetric,
    ptr: ToolbarPointerState,
    dt: Float,
    out: inout [Float]
  ) -> Bool {
    var springFlat: (
      Float, Float, Float, Float, Float, Float, Float,
      Float, Float, Float, Float, Float, Float, Float,
      Float, Float, Float, Float, Float, Float, Float
    ) = (
      sp.rx.v, sp.rx.vel, sp.ry.v, sp.ry.vel, sp.lift.v, sp.lift.vel, sp.press.v,
      sp.press.vel, sp.yOff.v, sp.yOff.vel, sp.scale.v, sp.scale.vel, sp.shLx.v, sp.shLx.vel,
      sp.shLy.v, sp.shLy.vel, sp.inv.v, sp.inv.vel, sp.awake.v, sp.awake.vel,
      sp.pressed ? 1.0 : 0.0
    )
    var slotFlat: (Float, Float, Float, Float, Float, Float, Float, Float, Float, Float) = (
      Float(index), br.cx, br.cy, br.quadSz, br.dockCx, br.dockCy, br.size,
      Float(icon.chunkStart), Float(icon.chunkCount), icon.rEst
    )
    var ptrFlat: (Float, Float, Float, Float, Float, Float, Float, Float, Float) = (
      ptr.pointerX, ptr.pointerY, ptr.pointerNear ? 1.0 : 0.0,
      Float(ptr.activeIdx), Float(ptr.hoverIdx),
      ptr.canvasPtW, ptr.canvasPtH, ptr.canvasPxW, ptr.reduceMotion ? 1.0 : 0.0
    )
    let o = index * 24
    let moving: Bool = withUnsafeMutableBytes(of: &springFlat) { sRaw in
      withUnsafeBytes(of: &slotFlat) { slotRaw in
        withUnsafeBytes(of: &ptrFlat) { ptrRaw in
          guard
            let sPtr = sRaw.bindMemory(to: Float.self).baseAddress,
            let slotPtr = slotRaw.bindMemory(to: Float.self).baseAddress,
            let pPtr = ptrRaw.bindMemory(to: Float.self).baseAddress
          else { return false }
          if o >= 0, o + 24 <= out.count {
            return out.withUnsafeMutableBufferPointer { outBuf in
              guard let outBase = outBuf.baseAddress else { return false }
              return CanvasClientFFI.stepAndPackToolbarIcon(
                spring: sPtr,
                slot: slotPtr,
                ptr: pPtr,
                dt: dt,
                out: outBase.advanced(by: o)
              )
            }
          }
          var scratchOut: (
            Float, Float, Float, Float, Float, Float, Float, Float,
            Float, Float, Float, Float, Float, Float, Float, Float,
            Float, Float, Float, Float, Float, Float, Float, Float
          ) = (0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
          return withUnsafeMutableBytes(of: &scratchOut) { outRaw in
            guard let outBase = outRaw.bindMemory(to: Float.self).baseAddress else { return false }
            return CanvasClientFFI.stepAndPackToolbarIcon(
              spring: sPtr,
              slot: slotPtr,
              ptr: pPtr,
              dt: dt,
              out: outBase
            )
          }
        }
      }
    }
    sp.rx = ToolbarSpringAxis(v: springFlat.0, vel: springFlat.1)
    sp.ry = ToolbarSpringAxis(v: springFlat.2, vel: springFlat.3)
    sp.lift = ToolbarSpringAxis(v: springFlat.4, vel: springFlat.5)
    sp.press = ToolbarSpringAxis(v: springFlat.6, vel: springFlat.7)
    sp.yOff = ToolbarSpringAxis(v: springFlat.8, vel: springFlat.9)
    sp.scale = ToolbarSpringAxis(v: springFlat.10, vel: springFlat.11)
    sp.shLx = ToolbarSpringAxis(v: springFlat.12, vel: springFlat.13)
    sp.shLy = ToolbarSpringAxis(v: springFlat.14, vel: springFlat.15)
    sp.inv = ToolbarSpringAxis(v: springFlat.16, vel: springFlat.17)
    sp.awake = ToolbarSpringAxis(v: springFlat.18, vel: springFlat.19)
    return moving
  }
}
