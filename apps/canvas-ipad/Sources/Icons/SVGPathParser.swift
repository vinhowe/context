import CoreGraphics
import Foundation
import os

/// Spec-compliant SVG 1.1 path `d` parser compiling into cached `CGPath` instances.
/// Handles M/L/H/V/C/S/Q/T/A/Z (absolute & relative) with exact elliptical-arc-to-cubic math.
enum SVGPathParser {
  private final class PathBox: @unchecked Sendable {
    let path: CGPath
    init(_ path: CGPath) { self.path = path }
  }

  private static let cacheLock = OSAllocatedUnfairLock<[String: PathBox]>(initialState: [:])

  static func path(for d: String) -> CGPath {
    if let cached = cacheLock.withLock({ $0[d] }) {
      return cached.path
    }
    let box = PathBox(parseUncached(d))
    cacheLock.withLock { $0[d] = box }
    return box.path
  }

  static func parseUncached(_ d: String) -> CGPath {
    var scanner = Scanner(d)
    let path = CGMutablePath()
    var cur = CGPoint.zero
    var start = CGPoint.zero
    var lastCubicCtrl: CGPoint?
    var lastQuadCtrl: CGPoint?
    var cmd: UInt8 = 0

    while true {
      scanner.skipSeparators()
      if let nextCmd = scanner.readCommand() {
        cmd = nextCmd
      } else if cmd == 0 || !scanner.hasNumberAhead() {
        break
      }

      switch cmd {
      case UInt8(ascii: "M"), UInt8(ascii: "m"):
        let rel = cmd == UInt8(ascii: "m")
        guard let x = scanner.readNumber(), let y = scanner.readNumber() else { return path }
        cur = rel ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
        start = cur
        path.move(to: cur)
        lastCubicCtrl = nil
        lastQuadCtrl = nil
        cmd = rel ? UInt8(ascii: "l") : UInt8(ascii: "L")

      case UInt8(ascii: "L"), UInt8(ascii: "l"):
        let rel = cmd == UInt8(ascii: "l")
        guard let x = scanner.readNumber(), let y = scanner.readNumber() else { return path }
        cur = rel ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
        path.addLine(to: cur)
        lastCubicCtrl = nil
        lastQuadCtrl = nil

      case UInt8(ascii: "H"), UInt8(ascii: "h"):
        let rel = cmd == UInt8(ascii: "h")
        guard let x = scanner.readNumber() else { return path }
        cur = CGPoint(x: rel ? cur.x + x : x, y: cur.y)
        path.addLine(to: cur)
        lastCubicCtrl = nil
        lastQuadCtrl = nil

      case UInt8(ascii: "V"), UInt8(ascii: "v"):
        let rel = cmd == UInt8(ascii: "v")
        guard let y = scanner.readNumber() else { return path }
        cur = CGPoint(x: cur.x, y: rel ? cur.y + y : y)
        path.addLine(to: cur)
        lastCubicCtrl = nil
        lastQuadCtrl = nil

      case UInt8(ascii: "C"), UInt8(ascii: "c"):
        let rel = cmd == UInt8(ascii: "c")
        guard
          let x1 = scanner.readNumber(), let y1 = scanner.readNumber(),
          let x2 = scanner.readNumber(), let y2 = scanner.readNumber(),
          let x = scanner.readNumber(), let y = scanner.readNumber()
        else { return path }
        let c1 = rel ? CGPoint(x: cur.x + x1, y: cur.y + y1) : CGPoint(x: x1, y: y1)
        let c2 = rel ? CGPoint(x: cur.x + x2, y: cur.y + y2) : CGPoint(x: x2, y: y2)
        cur = rel ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
        path.addCurve(to: cur, control1: c1, control2: c2)
        lastCubicCtrl = c2
        lastQuadCtrl = nil

      case UInt8(ascii: "S"), UInt8(ascii: "s"):
        let rel = cmd == UInt8(ascii: "s")
        guard
          let x2 = scanner.readNumber(), let y2 = scanner.readNumber(),
          let x = scanner.readNumber(), let y = scanner.readNumber()
        else { return path }
        let c1 = lastCubicCtrl.map { CGPoint(x: 2 * cur.x - $0.x, y: 2 * cur.y - $0.y) } ?? cur
        let c2 = rel ? CGPoint(x: cur.x + x2, y: cur.y + y2) : CGPoint(x: x2, y: y2)
        cur = rel ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
        path.addCurve(to: cur, control1: c1, control2: c2)
        lastCubicCtrl = c2
        lastQuadCtrl = nil

      case UInt8(ascii: "Q"), UInt8(ascii: "q"):
        let rel = cmd == UInt8(ascii: "q")
        guard
          let x1 = scanner.readNumber(), let y1 = scanner.readNumber(),
          let x = scanner.readNumber(), let y = scanner.readNumber()
        else { return path }
        let c1 = rel ? CGPoint(x: cur.x + x1, y: cur.y + y1) : CGPoint(x: x1, y: y1)
        cur = rel ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
        path.addQuadCurve(to: cur, control: c1)
        lastQuadCtrl = c1
        lastCubicCtrl = nil

      case UInt8(ascii: "T"), UInt8(ascii: "t"):
        let rel = cmd == UInt8(ascii: "t")
        guard let x = scanner.readNumber(), let y = scanner.readNumber() else { return path }
        let c1 = lastQuadCtrl.map { CGPoint(x: 2 * cur.x - $0.x, y: 2 * cur.y - $0.y) } ?? cur
        cur = rel ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
        path.addQuadCurve(to: cur, control: c1)
        lastQuadCtrl = c1
        lastCubicCtrl = nil

      case UInt8(ascii: "A"), UInt8(ascii: "a"):
        let rel = cmd == UInt8(ascii: "a")
        guard
          let rx = scanner.readNumber(), let ry = scanner.readNumber(),
          let xRot = scanner.readNumber(),
          let largeArc = scanner.readFlag(), let sweep = scanner.readFlag(),
          let x = scanner.readNumber(), let y = scanner.readNumber()
        else { return path }
        let end = rel ? CGPoint(x: cur.x + x, y: cur.y + y) : CGPoint(x: x, y: y)
        addSVGArc(
          to: path,
          from: cur,
          to: end,
          radii: CGSize(width: rx, height: ry),
          xAxisRotationDeg: xRot,
          largeArc: largeArc,
          sweep: sweep
        )
        cur = end
        lastCubicCtrl = nil
        lastQuadCtrl = nil

      case UInt8(ascii: "Z"), UInt8(ascii: "z"):
        path.closeSubpath()
        cur = start
        lastCubicCtrl = nil
        lastQuadCtrl = nil
        cmd = 0

      default:
        return path
      }
    }
    return path
  }

  /// W3C SVG 1.1 Appendix F.6.5/F.6.6 endpoint-to-center elliptical arc conversion into cubic Beziers.
  private static func addSVGArc(
    to path: CGMutablePath,
    from p0: CGPoint,
    to p1: CGPoint,
    radii: CGSize,
    xAxisRotationDeg: Double,
    largeArc: Bool,
    sweep: Bool
  ) {
    if p0 == p1 { return }
    var rx = abs(radii.width)
    var ry = abs(radii.height)
    if rx < 1e-6 || ry < 1e-6 {
      path.addLine(to: p1)
      return
    }

    let phi = xAxisRotationDeg * .pi / 180.0
    let cosPhi = cos(phi)
    let sinPhi = sin(phi)
    let dx2 = (p0.x - p1.x) * 0.5
    let dy2 = (p0.y - p1.y) * 0.5
    let x1p = cosPhi * dx2 + sinPhi * dy2
    let y1p = -sinPhi * dx2 + cosPhi * dy2

    let lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
    if lambda > 1.0 {
      let scale = sqrt(lambda)
      rx *= scale
      ry *= scale
    }

    let rx2 = rx * rx
    let ry2 = ry * ry
    let num = max(0.0, rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p)
    let den = max(1e-12, rx2 * y1p * y1p + ry2 * x1p * x1p)
    let factor = (largeArc == sweep ? -1.0 : 1.0) * sqrt(num / den)
    let cxp = factor * (rx * y1p / ry)
    let cyp = factor * (-ry * x1p / rx)

    let cx = cosPhi * cxp - sinPhi * cyp + (p0.x + p1.x) * 0.5
    let cy = sinPhi * cxp + cosPhi * cyp + (p0.y + p1.y) * 0.5

    let ux = (x1p - cxp) / rx
    let uy = (y1p - cyp) / ry
    let vx = (-x1p - cxp) / rx
    let vy = (-y1p - cyp) / ry

    let theta1 = vectorAngle(ux: 1, uy: 0, vx: ux, vy: uy)
    var dTheta = vectorAngle(ux: ux, uy: uy, vx: vx, vy: vy)
    if !sweep && dTheta > 0 { dTheta -= 2 * .pi }
    if sweep && dTheta < 0 { dTheta += 2 * .pi }

    let segments = max(1, Int(ceil(abs(dTheta) / (.pi * 0.5))))
    let delta = dTheta / Double(segments)
    let alpha = (4.0 / 3.0) * tan(delta * 0.25)

    for i in 0..<segments {
      let t0 = theta1 + Double(i) * delta
      let t1 = t0 + delta
      let cos0 = cos(t0), sin0 = sin(t0)
      let cos1 = cos(t1), sin1 = sin(t1)

      let q1x = cos0 - alpha * sin0
      let q1y = sin0 + alpha * cos0
      let q2x = cos1 + alpha * sin1
      let q2y = sin1 - alpha * cos1

      let mapPt = { (ex: Double, ey: Double) -> CGPoint in
        let sx = ex * rx
        let sy = ey * ry
        return CGPoint(
          x: cx + cosPhi * sx - sinPhi * sy,
          y: cy + sinPhi * sx + cosPhi * sy
        )
      }
      path.addCurve(to: mapPt(cos1, sin1), control1: mapPt(q1x, q1y), control2: mapPt(q2x, q2y))
    }
  }

  private static func vectorAngle(ux: Double, uy: Double, vx: Double, vy: Double) -> Double {
    let dot = ux * vx + uy * vy
    let len = max(1e-12, hypot(ux, uy) * hypot(vx, vy))
    let angle = acos(min(1.0, max(-1.0, dot / len)))
    return (ux * vy - uy * vx) < 0 ? -angle : angle
  }
}

private struct Scanner {
  private let bytes: [UInt8]
  private var index: Int = 0

  init(_ string: String) {
    self.bytes = Array(string.utf8)
  }

  mutating func skipSeparators() {
    while index < bytes.count {
      let b = bytes[index]
      if b == UInt8(ascii: " ") || b == UInt8(ascii: ",") || b == UInt8(ascii: "\t")
        || b == UInt8(ascii: "\n") || b == UInt8(ascii: "\r")
      {
        index += 1
      } else {
        break
      }
    }
  }

  mutating func readCommand() -> UInt8? {
    skipSeparators()
    guard index < bytes.count else { return nil }
    let b = bytes[index]
    let isUpper = b >= UInt8(ascii: "A") && b <= UInt8(ascii: "Z")
    let isLower = b >= UInt8(ascii: "a") && b <= UInt8(ascii: "z")
    guard isUpper || isLower else { return nil }
    index += 1
    return b
  }

  func hasNumberAhead() -> Bool {
    guard index < bytes.count else { return false }
    let b = bytes[index]
    return (b >= UInt8(ascii: "0") && b <= UInt8(ascii: "9"))
      || b == UInt8(ascii: "-") || b == UInt8(ascii: "+") || b == UInt8(ascii: ".")
  }

  mutating func readFlag() -> Bool? {
    skipSeparators()
    guard index < bytes.count else { return nil }
    let b = bytes[index]
    if b == UInt8(ascii: "0") {
      index += 1
      return false
    }
    if b == UInt8(ascii: "1") {
      index += 1
      return true
    }
    return nil
  }

  mutating func readNumber() -> Double? {
    skipSeparators()
    let start = index
    if index < bytes.count && (bytes[index] == UInt8(ascii: "-") || bytes[index] == UInt8(ascii: "+")) {
      index += 1
    }
    var hasDigits = false
    while index < bytes.count && bytes[index] >= UInt8(ascii: "0") && bytes[index] <= UInt8(ascii: "9") {
      hasDigits = true
      index += 1
    }
    if index < bytes.count && bytes[index] == UInt8(ascii: ".") {
      index += 1
      while index < bytes.count && bytes[index] >= UInt8(ascii: "0") && bytes[index] <= UInt8(ascii: "9") {
        hasDigits = true
        index += 1
      }
    }
    guard hasDigits else {
      index = start
      return nil
    }
    if index < bytes.count && (bytes[index] == UInt8(ascii: "e") || bytes[index] == UInt8(ascii: "E")) {
      let expStart = index
      index += 1
      if index < bytes.count && (bytes[index] == UInt8(ascii: "-") || bytes[index] == UInt8(ascii: "+")) {
        index += 1
      }
      var hasExpDigits = false
      while index < bytes.count && bytes[index] >= UInt8(ascii: "0") && bytes[index] <= UInt8(ascii: "9") {
        hasExpDigits = true
        index += 1
      }
      if !hasExpDigits { index = expStart }
    }
    return Double(String(decoding: bytes[start..<index], as: UTF8.self))
  }
}
