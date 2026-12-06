import Foundation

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

struct ToolbarIconMeshRange: Decodable, Sendable {
  let id: String
  let indexStart: Int
  let indexCount: Int
}

private struct ToolbarMeshPackMeta: Decodable {
  let icons: [ToolbarIconMeta]
  let ranges: [ToolbarIconMeshRange]
}

/// Zero-copy unpacked 3D toolbar / Context logo geometry + startup-bake buffers built by canonical Rust `canvas-client`.
struct ToolbarMeshPack: Sendable {
  private static let magic: UInt32 = 0x544D_5031

  let data: Data
  let vertByteRange: Range<Int>
  let idxByteRange: Range<Int>
  let bezByteRange: Range<Int>
  let chunkByteRange: Range<Int>
  let tileByteRange: Range<Int>
  let vertCount: Int
  let icons: [ToolbarIconMeta]
  let ranges: [ToolbarIconMeshRange]

  static func unpack(_ data: Data) -> ToolbarMeshPack? {
    guard data.count >= 32 else { return nil }
    func u32(_ off: Int) -> Int {
      Int(
        UInt32(data[off])
          | (UInt32(data[off + 1]) << 8)
          | (UInt32(data[off + 2]) << 16)
          | (UInt32(data[off + 3]) << 24)
      )
    }
    guard UInt32(u32(0)) == magic else { return nil }
    let vertBytes = u32(4) * 4
    let idxBytes = u32(8) * 4
    let bezBytes = u32(12) * 4
    let chunkBytes = u32(16) * 4
    let tileBytes = u32(20) * 4
    let metaBytes = u32(24)

    var off = 32
    let vertRange = off..<(off + vertBytes)
    off += vertBytes
    let idxRange = off..<(off + idxBytes)
    off += idxBytes
    let bezRange = off..<(off + bezBytes)
    off += bezBytes
    let chunkRange = off..<(off + chunkBytes)
    off += chunkBytes
    let tileRange = off..<(off + tileBytes)
    off += tileBytes
    guard off + metaBytes == data.count,
      let meta = try? JSONDecoder().decode(ToolbarMeshPackMeta.self, from: data.subdata(in: off..<(off + metaBytes))),
      !meta.icons.isEmpty
    else {
      return nil
    }
    return ToolbarMeshPack(
      data: data,
      vertByteRange: vertRange,
      idxByteRange: idxRange,
      bezByteRange: bezRange,
      chunkByteRange: chunkRange,
      tileByteRange: tileRange,
      vertCount: vertBytes / (12 * 4),
      icons: meta.icons,
      ranges: meta.ranges
    )
  }

  static func loadBundled() -> ToolbarMeshPack? {
    guard let url = Bundle.main.url(forResource: "toolbar-icons-bezier", withExtension: "json"),
      let json = try? String(contentsOf: url, encoding: .utf8)
    else {
      return nil
    }
    return unpack(CanvasClientFFI.buildToolbarMeshPack(assetJson: json))
  }

  static func loadContextLogo() -> ToolbarMeshPack? {
    unpack(CanvasClientFFI.buildContextLogoMeshPack())
  }
}
