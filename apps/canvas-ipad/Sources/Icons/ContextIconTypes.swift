import Foundation

struct ContextIconStroke: Hashable, Sendable {
  let d: String
  let tier: Int
}

struct ContextIconDot: Hashable, Sendable {
  let cx: Double
  let cy: Double
  let r: Double
  let tier: Int
}

struct ContextIconRibbon: Hashable, Sendable {
  let d: String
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
  static let allIcons: [ContextIconName: ContextIconDef] = {
    var combined: [ContextIconName: ContextIconDef] = [:]
    combined.reserveCapacity(coreIcons.count + canvasIcons.count + statusIcons.count + workspaceIcons.count)
    for (k, v) in coreIcons { combined[k] = v }
    for (k, v) in canvasIcons { combined[k] = v }
    for (k, v) in statusIcons { combined[k] = v }
    for (k, v) in workspaceIcons { combined[k] = v }
    return combined
  }()

  static func definition(for name: ContextIconName) -> ContextIconDef {
    allIcons[name] ?? ContextIconDef(gain: 1.28)
  }
}
