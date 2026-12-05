import Foundation

enum ContextIconPathOp: Hashable, Sendable {
  case m(Double, Double)
  case l(Double, Double)
  case c(Double, Double, Double, Double, Double, Double)
  case z
}

struct ContextIconStroke: Hashable, Sendable {
  let ops: [ContextIconPathOp]
  let tier: Int
}

struct ContextIconDot: Hashable, Sendable {
  let cx: Double
  let cy: Double
  let r: Double
  let tier: Int
}

struct ContextIconRibbon: Hashable, Sendable {
  let ops: [ContextIconPathOp]
  let x1: Double
  let y1: Double
  let x2: Double
  let y2: Double
  let o0: Double
  let o1: Double
}

struct ContextIconDef: Hashable, Sendable {
  let gain: Float
  let strokes: [ContextIconStroke]
  let dots: [ContextIconDot]
  let ribbons: [ContextIconRibbon]

  init(
    gain: Float,
    strokes: [ContextIconStroke] = [],
    dots: [ContextIconDot] = [],
    ribbons: [ContextIconRibbon] = []
  ) {
    self.gain = gain
    self.strokes = strokes
    self.dots = dots
    self.ribbons = ribbons
  }
}

enum ContextIconRegistry {
  static func definition(for name: ContextIconName) -> ContextIconDef {
    coreIcon(for: name)
      ?? canvasIcon(for: name)
      ?? statusIcon(for: name)
      ?? workspaceIcon(for: name)
      ?? ContextIconDef(gain: 1.28)
  }
}
