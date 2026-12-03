import CoreGraphics
import Foundation

/// Approved interactive feel constants matching `apps/canvas-web/src/lib/gpu/toolbar-3d-types.ts`.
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

enum Toolbar3DPhysics {
  private static let rotSpring = ToolbarSpringParams(k: 230, d: 19, epsV: 2e-4, epsVel: 1e-3)
  private static let liftSpring = ToolbarSpringParams(k: 260, d: 20, epsV: 5e-4, epsVel: 2e-3)
  private static let pressSpring = ToolbarSpringParams(k: 420, d: 26, epsV: 5e-4, epsVel: 2e-3)
  private static let yOffSpring = ToolbarSpringParams(k: 250, d: 21, epsV: 1e-2, epsVel: 5e-2)
  private static let scaleSpring = ToolbarSpringParams(k: 250, d: 21, epsV: 5e-4, epsVel: 2e-3)
  private static let shSpring = ToolbarSpringParams(
    k: Toolbar3DConstants.shadowSpringK,
    d: Toolbar3DConstants.shadowSpringD,
    epsV: 5e-4,
    epsVel: 2e-3
  )
  private static let invSpring = ToolbarSpringParams(k: 320, d: 36, epsV: 1e-3, epsVel: 5e-3)
  private static let awakeSpring = ToolbarSpringParams(k: 260, d: 32, epsV: 1e-3, epsVel: 5e-3)

  private static func clampUnit(_ x: Float) -> Float {
    max(-1.0, min(1.0, x))
  }

  private static func stepAxis(
    _ axis: inout ToolbarSpringAxis,
    target: Float,
    params p: ToolbarSpringParams,
    dt: Float
  ) -> Bool {
    let a = (target - axis.v) * p.k - axis.vel * p.d
    axis.vel += a * dt
    axis.v += axis.vel * dt
    return abs(axis.v - target) > p.epsV || abs(axis.vel) > p.epsVel
  }

  private static func computeLight(
    metric br: ToolbarButtonMetric,
    ptr: ToolbarPointerState
  ) -> (Float, Float, Float) {
    guard ptr.pointerNear && !ptr.reduceMotion else {
      return (Toolbar3DConstants.baseLx, Toolbar3DConstants.baseLy, Toolbar3DConstants.baseLz)
    }
    let dx = clampUnit((ptr.pointerX - br.dockCx) / 260.0)
    let dy = clampUnit((ptr.pointerY - br.dockCy) / 260.0)
    let lx = Toolbar3DConstants.baseLx + dx * Toolbar3DConstants.lightFollow * 0.58
    let ly = Toolbar3DConstants.baseLy + dy * Toolbar3DConstants.lightFollow * 0.58
    let lz = Toolbar3DConstants.baseLz
    let len = sqrt(lx * lx + ly * ly + lz * lz)
    return (lx / len, ly / len, lz / len)
  }

  private static func computePoseTargets(
    index i: Int,
    metric br: ToolbarButtonMetric,
    ptr: ToolbarPointerState
  ) -> (rx: Float, ry: Float, lift: Float) {
    let lift: Float = (i == ptr.activeIdx) ? 0.16 : 0.0
    guard ptr.pointerNear && !ptr.reduceMotion else {
      return (0, 0, lift)
    }
    let dx = (ptr.pointerX - br.dockCx) / max(1.0, br.size * 0.65)
    let dy = (ptr.pointerY - br.dockCy) / max(1.0, br.size * 0.65)
    let cdx = clampUnit(dx)
    let cdy = clampUnit(dy)
    if i == ptr.hoverIdx {
      return (-cdy * Toolbar3DConstants.maxTiltRad, cdx * Toolbar3DConstants.maxTiltRad, 0.72)
    }
    let dist = hypot(dx, dy)
    if dist >= 2.6 { return (0, 0, lift) }
    let fall = pow(1.0 - dist / 2.6, 2.0) * 0.32
    return (
      -cdy * Toolbar3DConstants.maxTiltRad * fall,
      cdx * Toolbar3DConstants.maxTiltRad * fall,
      max(lift, fall * 0.35)
    )
  }

  private static func computeShadowTarget(
    metric br: ToolbarButtonMetric,
    ptr: ToolbarPointerState
  ) -> (Float, Float) {
    guard ptr.pointerNear && !ptr.reduceMotion else {
      return (Toolbar3DConstants.fixShLx, Toolbar3DConstants.fixShLy)
    }
    let dx = clampUnit((ptr.pointerX - br.dockCx) / 260.0)
    let dy = clampUnit((ptr.pointerY - br.dockCy) / 260.0)
    return (
      Toolbar3DConstants.fixShLx * 0.45 + dx * Toolbar3DConstants.lightFollow * 0.62,
      Toolbar3DConstants.fixShLy * 0.45 + dy * Toolbar3DConstants.lightFollow * 0.62
    )
  }

  static func stepAndPackIcon(
    index: Int,
    icon: ToolbarIconMeta,
    spring sp: inout ToolbarIconSpring,
    metric br: ToolbarButtonMetric,
    ptr: ToolbarPointerState,
    dt: Float,
    out: inout [Float]
  ) -> Bool {
    let isHov = index == ptr.hoverIdx
    let isAct = index == ptr.activeIdx
    let targetYOff: Float = 0.0
    let targetScale: Float = (isAct || isHov) ? 1.02 : 0.96
    let targetAwake: Float = isAct ? 1.0 : (isHov ? 0.88 : 0.0)
    let targetInv: Float = isAct ? 1.0 : 0.0

    let moving: Bool
    if ptr.reduceMotion {
      // Accessibility Reduce Motion: instant crisp 3D lighting & active inversion, zero tilt/bounce.
      sp.rx = ToolbarSpringAxis(v: 0)
      sp.ry = ToolbarSpringAxis(v: 0)
      sp.lift = ToolbarSpringAxis(v: isAct ? 0.16 : 0.0)
      sp.press = ToolbarSpringAxis(v: sp.pressed ? 0.5 : 0.0)
      sp.yOff = ToolbarSpringAxis(v: 0)
      sp.scale = ToolbarSpringAxis(v: targetScale)
      sp.shLx = ToolbarSpringAxis(v: Toolbar3DConstants.fixShLx)
      sp.shLy = ToolbarSpringAxis(v: Toolbar3DConstants.fixShLy)
      sp.inv = ToolbarSpringAxis(v: targetInv)
      sp.awake = ToolbarSpringAxis(v: targetAwake)
      moving = false
    } else {
      let pose = computePoseTargets(index: index, metric: br, ptr: ptr)
      let (shTgtX, shTgtY) = computeShadowTarget(metric: br, ptr: ptr)
      var anyMoving = false
      if stepAxis(&sp.rx, target: pose.rx, params: rotSpring, dt: dt) { anyMoving = true }
      if stepAxis(&sp.ry, target: pose.ry, params: rotSpring, dt: dt) { anyMoving = true }
      if stepAxis(&sp.lift, target: pose.lift, params: liftSpring, dt: dt) { anyMoving = true }
      if stepAxis(&sp.press, target: sp.pressed ? 1.0 : 0.0, params: pressSpring, dt: dt) { anyMoving = true }
      if stepAxis(&sp.yOff, target: targetYOff, params: yOffSpring, dt: dt) { anyMoving = true }
      if stepAxis(&sp.scale, target: targetScale, params: scaleSpring, dt: dt) { anyMoving = true }
      if stepAxis(&sp.shLx, target: shTgtX, params: shSpring, dt: dt) { anyMoving = true }
      if stepAxis(&sp.shLy, target: shTgtY, params: shSpring, dt: dt) { anyMoving = true }
      if stepAxis(&sp.inv, target: targetInv, params: invSpring, dt: dt) { anyMoving = true }
      if stepAxis(&sp.awake, target: targetAwake, params: awakeSpring, dt: dt) { anyMoving = true }
      moving = anyMoving
    }

    packInstance(index: index, icon: icon, spring: sp, metric: br, ptr: ptr, out: &out)
    return moving
  }

  private static func packInstance(
    index: Int,
    icon: ToolbarIconMeta,
    spring sp: ToolbarIconSpring,
    metric br: ToolbarButtonMetric,
    ptr: ToolbarPointerState,
    out: inout [Float]
  ) {
    let qSz = br.quadSz * sp.scale.v
    let qCy = br.cy + sp.yOff.v
    let nw = qSz / max(1.0, ptr.canvasPtW)
    let nh = qSz / max(1.0, ptr.canvasPtH)
    let (lx, ly, lz) = computeLight(metric: br, ptr: ptr)
    let shLz = Toolbar3DConstants.baseLz
    let shLen = sqrt(sp.shLx.v * sp.shLx.v + sp.shLy.v * sp.shLy.v + shLz * shLz)
    let invClamped = max(0.0, min(1.0, sp.inv.v))
    let awakeClamped = max(0.0, min(1.0, sp.awake.v))

    let o = index * 24
    guard o + 23 < out.count else { return }
    out[o + 0] = (br.cx - qSz * 0.5) / max(1.0, ptr.canvasPtW)
    out[o + 1] = (qCy - qSz * 0.5) / max(1.0, ptr.canvasPtH)
    out[o + 2] = nw
    out[o + 3] = nh
    out[o + 4] = sp.rx.v
    out[o + 5] = sp.ry.v
    out[o + 6] = sp.lift.v
    out[o + 7] = sp.press.v
    out[o + 8] = Float(icon.chunkStart)
    out[o + 9] = Float(icon.chunkCount)
    out[o + 10] = icon.rEst
    out[o + 11] = 128.0 / max(1.0, nw * ptr.canvasPxW)
    out[o + 12] = lx
    out[o + 13] = ly
    out[o + 14] = lz
    out[o + 15] = Toolbar3DConstants.perspFactor
    out[o + 16] = sp.shLx.v / shLen
    out[o + 17] = sp.shLy.v / shLen
    out[o + 18] = shLz / shLen
    out[o + 19] = Float(index)
    out[o + 20] = invClamped
    out[o + 21] = awakeClamped
    out[o + 22] = 0
    out[o + 23] = 0
  }
}
