import Foundation
import simd

struct ToolbarBezierSegment: Decodable, Sendable {
  let A: [Float]
  let B: [Float]
  let C: [Float]
  let r: Float

  var aVec: SIMD3<Float> { Self.vec3(A) }
  var bVec: SIMD3<Float> { Self.vec3(B) }
  var cVec: SIMD3<Float> { Self.vec3(C) }

  private static func vec3(_ arr: [Float]) -> SIMD3<Float> {
    guard arr.count >= 3 else { return .zero }
    return SIMD3<Float>(arr[0], arr[1], arr[2])
  }
}

struct ToolbarBezierChunk: Decodable, Sendable {
  let bmin: [Float]
  let bmax: [Float]
  let start: Int
  let count: Int

  var minVec: SIMD3<Float> { bmin.count >= 3 ? SIMD3(bmin[0], bmin[1], bmin[2]) : .zero }
  var maxVec: SIMD3<Float> { bmax.count >= 3 ? SIMD3(bmax[0], bmax[1], bmax[2]) : .zero }
}

struct ToolbarIconMeta: Decodable, Sendable {
  let id: String
  let name: String
  let shortcut: String
  let bezStart: Int
  let bezCount: Int
  let chunkStart: Int
  let chunkCount: Int
  let rEst: Float
}

struct ToolbarIconsAsset: Decodable, Sendable {
  let icons: [ToolbarIconMeta]
  let chunks: [ToolbarBezierChunk]
  let beziers: [ToolbarBezierSegment]

  static func loadBundled() -> ToolbarIconsAsset? {
    guard let url = Bundle.main.url(forResource: "toolbar-icons-bezier", withExtension: "json"),
      let data = try? Data(contentsOf: url)
    else {
      return nil
    }
    return try? JSONDecoder().decode(ToolbarIconsAsset.self, from: data)
  }
}

struct ToolbarIconMeshRange: Sendable {
  let id: String
  let indexStart: Int
  let indexCount: Int
}

struct ToolbarMeshGeometry: Sendable {
  let vertData: [Float]
  let idxData: [UInt32]
  let vertCount: Int
  let ranges: [ToolbarIconMeshRange]
}

struct ToolbarPackedBakeData: Sendable {
  let bezierFloats: [Float]
  let chunkFloats: [Float]
  let tileFloats: [Float]
}

private struct CurveFrame {
  let p: SIMD3<Float>
  let t: SIMD3<Float>
  let u: SIMD3<Float>
  let v: SIMD3<Float>
}

private struct ChunkRef {
  let start: Float
  let count: Float
}

/// Exact port of Web `toolbar-3d-curves.ts` + `toolbar-3d-mesh.ts` + `packBezierBuffers`.
enum Toolbar3DMeshBuilder {
  private static let sides = 24
  private static let capStacks = 6

  static func build(from asset: ToolbarIconsAsset) -> ToolbarMeshGeometry {
    var verts: [Float] = []
    var indices: [UInt32] = []
    var ranges: [ToolbarIconMeshRange] = []
    verts.reserveCapacity(48_000 * 12)
    indices.reserveCapacity(90_000)

    for ic in asset.icons {
      let idxStart = indices.count
      let chunk = ChunkRef(start: Float(ic.chunkStart), count: Float(ic.chunkCount))
      let endIdx = min(asset.beziers.count, ic.bezStart + ic.bezCount)
      if ic.bezStart < endIdx {
        let slice = Array(asset.beziers[ic.bezStart..<endIdx])
        for stroke in partitionStrokes(slice) {
          emitStroke(stroke, chunk: chunk, verts: &verts, indices: &indices)
        }
      }
      ranges.append(ToolbarIconMeshRange(id: ic.id, indexStart: idxStart, indexCount: indices.count - idxStart))
    }

    return ToolbarMeshGeometry(
      vertData: verts,
      idxData: indices,
      vertCount: verts.count / 12,
      ranges: ranges
    )
  }

  static func packBakeData(from asset: ToolbarIconsAsset) -> ToolbarPackedBakeData {
    var bezF32 = [Float](repeating: 0, count: asset.beziers.count * 12)
    for (i, bz) in asset.beziers.enumerated() {
      let a = bz.aVec
      let b = bz.bVec
      let c = bz.cVec
      let quad = a - 2 * b + c
      let bb = simd_dot(quad, quad)
      let o = i * 12
      bezF32[o + 0] = a.x; bezF32[o + 1] = a.y; bezF32[o + 2] = a.z; bezF32[o + 3] = bz.r
      bezF32[o + 4] = b.x - a.x; bezF32[o + 5] = b.y - a.y; bezF32[o + 6] = b.z - a.z; bezF32[o + 7] = bb
      if bb >= 1e-4 {
        bezF32[o + 8] = quad.x; bezF32[o + 9] = quad.y; bezF32[o + 10] = quad.z; bezF32[o + 11] = 1.0 / bb
      } else {
        let ba = c - a
        let ba2 = simd_dot(ba, ba)
        bezF32[o + 8] = ba.x; bezF32[o + 9] = ba.y; bezF32[o + 10] = ba.z
        bezF32[o + 11] = ba2 > 1e-10 ? 1.0 / ba2 : 0.0
      }
    }

    var chF32 = [Float](repeating: 0, count: asset.chunks.count * 8)
    for (i, ch) in asset.chunks.enumerated() {
      let mn = ch.minVec
      let mx = ch.maxVec
      let o = i * 8
      chF32[o + 0] = mn.x; chF32[o + 1] = mn.y; chF32[o + 2] = mn.z; chF32[o + 3] = Float(ch.start)
      chF32[o + 4] = mx.x; chF32[o + 5] = mx.y; chF32[o + 6] = mx.z; chF32[o + 7] = Float(ch.count)
    }

    var tiles = [Float](repeating: 0, count: asset.icons.count * 8)
    let grid = Toolbar3DConstants.shadowAtlasGrid
    let invGrid = 1.0 / Float(grid)
    for (i, ic) in asset.icons.enumerated() {
      let o = i * 8
      tiles[o + 0] = Float(i % grid) * invGrid
      tiles[o + 1] = Float(i / grid) * invGrid
      tiles[o + 2] = invGrid
      tiles[o + 3] = invGrid
      tiles[o + 4] = Float(ic.chunkStart)
      tiles[o + 5] = Float(ic.chunkCount)
      tiles[o + 6] = ic.rEst
      tiles[o + 7] = 0
    }

    return ToolbarPackedBakeData(bezierFloats: bezF32, chunkFloats: chF32, tileFloats: tiles)
  }

  private static func safeNorm(_ v: SIMD3<Float>) -> SIMD3<Float> {
    let len = simd_length(v)
    return len > 1e-8 ? v / len : SIMD3<Float>(0, 0, 1)
  }

  private static func projectOrtho(_ prevU: SIMD3<Float>, tangent: SIMD3<Float>) -> SIMD3<Float> {
    let d = simd_dot(prevU, tangent)
    return safeNorm(prevU - tangent * d)
  }

  private static func partitionStrokes(_ bezs: [ToolbarBezierSegment]) -> [[ToolbarBezierSegment]] {
    var strokes: [[ToolbarBezierSegment]] = []
    var cur: [ToolbarBezierSegment] = []
    for bz in bezs {
      if let prev = cur.last,
        simd_distance(prev.cVec, bz.aVec) > 0.08 || abs(prev.r - bz.r) > 0.08
      {
        strokes.append(cur)
        cur = []
      }
      cur.append(bz)
    }
    if !cur.isEmpty { strokes.append(cur) }
    return strokes
  }

  private static func sampleStrokeCurve(
    _ stroke: [ToolbarBezierSegment],
    closed: Bool
  ) -> (pts: [SIMD3<Float>], tans: [SIMD3<Float>]) {
    var pts: [SIMD3<Float>] = []
    var tans: [SIMD3<Float>] = []
    for (bi, seg) in stroke.enumerated() {
      let a = seg.aVec
      let b = seg.bVec
      let c = seg.cVec
      let steps = max(3, Int(ceil((simd_distance(a, b) + simd_distance(b, c)) / 1.5)))
      let endS = (!closed && bi == stroke.count - 1) ? steps : (steps - 1)
      for s in 0...endS {
        let t = Float(s) / Float(steps)
        let omt = 1.0 - t
        pts.append(omt * omt * a + 2 * omt * t * b + t * t * c)
        tans.append(safeNorm(2 * omt * (b - a) + 2 * t * (c - b)))
      }
    }
    return (pts, tans)
  }

  private static func buildCurveFrames(
    pts: [SIMD3<Float>],
    tans: [SIMD3<Float>],
    closed: Bool
  ) -> [CurveFrame] {
    guard let t0 = tans.first else { return [] }
    let ref: SIMD3<Float> = abs(t0.z) < 0.9 ? SIMD3(0, 0, 1) : SIMD3(1, 0, 0)
    let u0 = safeNorm(simd_cross(t0, ref))
    let v0 = simd_cross(t0, u0)
    var us: [SIMD3<Float>] = [u0]
    var vs: [SIMD3<Float>] = [v0]

    var prevU = u0
    for tk in tans.dropFirst() {
      let uk = projectOrtho(prevU, tangent: tk)
      us.append(uk)
      vs.append(simd_cross(tk, uk))
      prevU = uk
    }
    if closed {
      let uWrap = projectOrtho(prevU, tangent: t0)
      let dTheta = atan2(simd_dot(uWrap, v0), simd_dot(uWrap, u0))
      let count = us.count
      for k in 1..<count {
        let ang = -dTheta * (Float(k) / Float(count))
        let ca = cos(ang)
        let sa = sin(ang)
        let uk = us[k]
        let vk = vs[k]
        us[k] = uk * ca + vk * sa
        vs[k] = vk * ca - uk * sa
      }
    }

    var frames: [CurveFrame] = []
    frames.reserveCapacity(pts.count)
    for k in 0..<min(pts.count, tans.count) {
      frames.append(CurveFrame(p: pts[k], t: tans[k], u: us[k], v: vs[k]))
    }
    return frames
  }

  @discardableResult
  private static func pushVert(
    _ p: SIMD3<Float>,
    norm n: SIMD3<Float>,
    r: Float,
    chunk: ChunkRef,
    verts: inout [Float]
  ) -> UInt32 {
    let idx = UInt32(verts.count / 12)
    let zHere = p.z - n.z * r
    let zNorm = max(-1.0, min(1.0, zHere / 4.65))
    verts.append(contentsOf: [p.x, p.y, p.z, zNorm, n.x, n.y, n.z, r, chunk.start, chunk.count, zHere, 0])
    return idx
  }

  private static func connectRings(_ r0: UInt32, _ r1: UInt32, indices: inout [UInt32]) {
    for j in 0..<UInt32(sides) {
      let jn = (j + 1) % UInt32(sides)
      indices.append(contentsOf: [r0 + j, r1 + j, r0 + jn, r0 + jn, r1 + j, r1 + jn])
    }
  }

  private static func emitRing(
    center c: SIMD3<Float>,
    r: Float,
    u: SIMD3<Float>,
    v: SIMD3<Float>,
    chunk: ChunkRef,
    verts: inout [Float]
  ) -> UInt32 {
    let base = UInt32(verts.count / 12)
    for j in 0..<sides {
      let th = (Float(j) / Float(sides)) * Float.pi * 2.0
      let n = cos(th) * u + sin(th) * v
      pushVert(c + r * n, norm: n, r: r, chunk: chunk, verts: &verts)
    }
    return base
  }

  private static func emitSphere(
    center: SIMD3<Float>,
    r: Float,
    chunk: ChunkRef,
    verts: inout [Float],
    indices: inout [UInt32]
  ) {
    let slices = 20
    let stacks = 12
    let base = UInt32(verts.count / 12)
    for st in 0...stacks {
      let phi = (Float(st) / Float(stacks)) * Float.pi
      let sp = sin(phi)
      let cp = cos(phi)
      for sl in 0...slices {
        let th = (Float(sl) / Float(slices)) * Float.pi * 2.0
        let n = SIMD3<Float>(sp * cos(th), sp * sin(th), cp)
        pushVert(center + r * n, norm: n, r: r, chunk: chunk, verts: &verts)
      }
    }
    let stride = UInt32(slices + 1)
    for st in 0..<UInt32(stacks) {
      for sl in 0..<UInt32(slices) {
        let a = base + st * stride + sl
        let b = a + stride
        indices.append(contentsOf: [a, a + 1, b, a + 1, b + 1, b])
      }
    }
  }

  private static func emitCap(
    center: SIMD3<Float>,
    r: Float,
    u: SIMD3<Float>,
    v: SIMD3<Float>,
    dir: SIMD3<Float>,
    ringBase: UInt32,
    chunk: ChunkRef,
    verts: inout [Float],
    indices: inout [UInt32]
  ) {
    var prevRing = ringBase
    for s in 1..<capStacks {
      let phi = (Float(s) / Float(capStacks)) * (Float.pi * 0.5)
      let cp = cos(phi)
      let sp = sin(phi)
      let curRing = UInt32(verts.count / 12)
      for j in 0..<sides {
        let th = (Float(j) / Float(sides)) * Float.pi * 2.0
        let rad = cos(th) * u + sin(th) * v
        let n = safeNorm(cp * rad + sp * dir)
        pushVert(center + r * n, norm: n, r: r, chunk: chunk, verts: &verts)
      }
      connectRings(prevRing, curRing, indices: &indices)
      prevRing = curRing
    }
    let pole = pushVert(center + r * dir, norm: dir, r: r, chunk: chunk, verts: &verts)
    for j in 0..<UInt32(sides) {
      indices.append(contentsOf: [prevRing + j, pole, prevRing + ((j + 1) % UInt32(sides))])
    }
  }

  private static func emitStroke(
    _ stroke: [ToolbarBezierSegment],
    chunk: ChunkRef,
    verts: inout [Float],
    indices: inout [UInt32]
  ) {
    guard let first = stroke.first, let last = stroke.last else { return }
    let r = first.r
    if stroke.count == 1 && simd_distance(first.aVec, first.cVec) < 0.6 {
      emitSphere(center: 0.5 * (first.aVec + first.cVec), r: r, chunk: chunk, verts: &verts, indices: &indices)
      return
    }
    let closed = simd_distance(last.cVec, first.aVec) < 0.08
    let (pts, tans) = sampleStrokeCurve(stroke, closed: closed)
    let frames = buildCurveFrames(pts: pts, tans: tans, closed: closed)
    guard frames.count >= 2 else { return }

    let rings = frames.map { frame in
      (frame: frame, base: emitRing(center: frame.p, r: r, u: frame.u, v: frame.v, chunk: chunk, verts: &verts))
    }
    let segCount = closed ? rings.count : rings.count - 1
    for k in 0..<segCount {
      connectRings(rings[k].base, rings[(k + 1) % rings.count].base, indices: &indices)
    }
    if !closed, let head = rings.first, let tail = rings.last {
      emitCap(
        center: head.frame.p, r: r, u: head.frame.u, v: head.frame.v,
        dir: -head.frame.t, ringBase: head.base, chunk: chunk, verts: &verts, indices: &indices
      )
      emitCap(
        center: tail.frame.p, r: r, u: tail.frame.u, v: tail.frame.v,
        dir: tail.frame.t, ringBase: tail.base, chunk: chunk, verts: &verts, indices: &indices
      )
    }
  }
}
