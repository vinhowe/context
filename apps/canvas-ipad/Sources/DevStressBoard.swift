import CoreGraphics
import Foundation
import UIKit

/// Procedural PNG generator (2 SDR mipmap patterns + 1 Display P3 ST 2084 HDR PQ calibration PNG)
/// and local virtual board hydrator for iPad Perf HUD stress benchmarks.
enum DevStressBoard {
  struct ProceduralBlob: Sendable {
    let sha256: String
    let data: Data
  }

  private static let pngSignature: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
  @MainActor private static var cachedBlobs: [ProceduralBlob]?

  /// Encode a linear SDR luminance multiplier (1.0 = 203 nits) as an 8-bit ST 2084 PQ code value.
  static func pqByteFromSdrMult(_ sdrMult: Double) -> UInt8 {
    let l = max(0.0, min(1.0, (sdrMult * 203.0) / 10000.0))
    let lm1 = pow(l, 0.1593017578125)
    let v = pow((0.8359375 + 18.8515625 * lm1) / (1.0 + 18.6875 * lm1), 78.84375)
    return UInt8(max(0, min(255, Int((v * 255.0).rounded()))))
  }

  private static func crc32(_ bytes: [UInt8]) -> UInt32 {
    var c: UInt32 = 0xFFFF_FFFF
    for byte in bytes {
      c ^= UInt32(byte)
      for _ in 0..<8 {
        c = (c & 1) != 0 ? (0xEDB8_8320 ^ (c >> 1)) : (c >> 1)
      }
    }
    return c ^ 0xFFFF_FFFF
  }

  /// Splice a valid 16-byte PNG `cICP` chunk immediately after `IHDR` (default: Display P3 + ST 2084 PQ).
  static func injectPngCicpChunk(_ pngData: Data, primaries: UInt8 = 12, transfer: UInt8 = 16) -> Data {
    guard pngData.count >= 33 else { return pngData }
    let bytes = [UInt8](pngData)
    for i in 0..<pngSignature.count where bytes[i] != pngSignature[i] {
      return pngData
    }
    let ihdrLen =
      (Int(bytes[8]) << 24) | (Int(bytes[9]) << 16) | (Int(bytes[10]) << 8) | Int(bytes[11])
    let insertAt = 8 + 12 + ihdrLen
    guard insertAt <= bytes.count else { return pngData }

    let typeAndData: [UInt8] = [0x63, 0x49, 0x43, 0x50, primaries, transfer, 0, 1]
    let crc = crc32(typeAndData)
    var chunk: [UInt8] = [0, 0, 0, 4]
    chunk.append(contentsOf: typeAndData)
    chunk.append(UInt8((crc >> 24) & 0xFF))
    chunk.append(UInt8((crc >> 16) & 0xFF))
    chunk.append(UInt8((crc >> 8) & 0xFF))
    chunk.append(UInt8(crc & 0xFF))

    var out = Data(capacity: bytes.count + chunk.count)
    out.append(contentsOf: bytes[0..<insertAt])
    out.append(contentsOf: chunk)
    out.append(contentsOf: bytes[insertAt..<bytes.count])
    return out
  }

  private static func pqColor(_ r: Double, _ g: Double, _ b: Double) -> UIColor {
    UIColor(
      red: CGFloat(pqByteFromSdrMult(r)) / 255.0,
      green: CGFloat(pqByteFromSdrMult(g)) / 255.0,
      blue: CGFloat(pqByteFromSdrMult(b)) / 255.0,
      alpha: 1.0
    )
  }

  private static func renderSdrPatternPng(width: Int, height: Int, variant: Int) -> Data? {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    format.opaque = true
    let size = CGSize(width: width, height: height)
    let img = UIGraphicsImageRenderer(size: size, format: format).image { ctx in
      let cg = ctx.cgContext
      let colors: [CGColor] = variant == 0
        ? [
          UIColor(red: 0.06, green: 0.09, blue: 0.16, alpha: 1).cgColor,
          UIColor(red: 0.11, green: 0.31, blue: 0.85, alpha: 1).cgColor,
          UIColor(red: 0.98, green: 0.45, blue: 0.09, alpha: 1).cgColor,
        ]
        : [
          UIColor(red: 0.08, green: 0.33, blue: 0.18, alpha: 1).cgColor,
          UIColor(red: 0.05, green: 0.58, blue: 0.53, alpha: 1).cgColor,
          UIColor(red: 0.92, green: 0.70, blue: 0.03, alpha: 1).cgColor,
        ]
      if let grad = CGGradient(
        colorsSpace: CGColorSpaceCreateDeviceRGB(),
        colors: colors as CFArray,
        locations: [0.0, 0.5, 1.0]
      ) {
        cg.drawLinearGradient(grad, start: .zero, end: CGPoint(x: size.width, y: size.height), options: [])
      }
      cg.setStrokeColor(UIColor(white: 1.0, alpha: 0.22).cgColor)
      cg.setLineWidth(2.0)
      for x in stride(from: 0, through: width, by: 64) {
        cg.move(to: CGPoint(x: x, y: 0))
        cg.addLine(to: CGPoint(x: x, y: height))
      }
      for y in stride(from: 0, through: height, by: 64) {
        cg.move(to: CGPoint(x: 0, y: y))
        cg.addLine(to: CGPoint(x: width, y: y))
      }
      cg.strokePath()
      cg.setStrokeColor(UIColor(white: 1.0, alpha: 0.65).cgColor)
      cg.setLineWidth(4.0)
      for r in stride(from: 80.0, through: 520.0, by: 55.0) {
        cg.strokeEllipse(
          in: CGRect(x: size.width * 0.5 - r, y: size.height * 0.5 - r, width: r * 2.0, height: r * 2.0)
        )
      }
      let label = "MIPMAP LOD PATTERN #\(variant + 1) (\(width)x\(height))"
      let attrs: [NSAttributedString.Key: Any] = [
        .font: UIFont.systemFont(ofSize: 44, weight: .semibold),
        .foregroundColor: UIColor(white: 1.0, alpha: 0.9),
      ]
      (label as NSString).draw(at: CGPoint(x: 64, y: 52), withAttributes: attrs)
    }
    return img.pngData()
  }

  private static func renderHdrPqPatternPng(width: Int, height: Int) -> Data? {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    format.opaque = true
    let size = CGSize(width: width, height: height)
    let img = UIGraphicsImageRenderer(size: size, format: format).image { ctx in
      let cg = ctx.cgContext
      pqColor(0.06, 0.06, 0.08).setFill()
      cg.fill(CGRect(origin: .zero, size: size))

      let stops = [0.5, 1.0, 1.5, 2.0, 3.0, 4.0]
      let padX = 80
      let gap = 24
      let barW = (width - padX * 2 - gap * (stops.count - 1)) / stops.count
      for (i, mult) in stops.enumerated() {
        let x = padX + i * (barW + gap)
        pqColor(mult, mult, mult).setFill()
        cg.fill(CGRect(x: x, y: 160, width: barW, height: 480))
        let textCol = mult >= 1.0 ? pqColor(0.05, 0.05, 0.06) : pqColor(0.95, 0.95, 0.95)
        let title = mult == 1.0 ? "1.0x SDR" : String(format: "%.1fx EDR", mult)
        (title as NSString).draw(
          at: CGPoint(x: x + 20, y: 572),
          withAttributes: [.font: UIFont.systemFont(ofSize: 36, weight: .bold), .foregroundColor: textCol]
        )
      }

      let swatches: [(String, Double, Double, Double)] = [
        ("P3 Red 2.5x", 2.5, 0.05, 0.05),
        ("P3 Green 2.5x", 0.05, 2.5, 0.05),
        ("P3 Cyan 2.5x", 0.05, 2.4, 2.5),
        ("P3 Gold 3.0x", 3.0, 2.1, 0.08),
        ("P3 Magenta 2.5x", 2.5, 0.08, 2.3),
      ]
      let swW = (width - padX * 2 - gap * (swatches.count - 1)) / swatches.count
      for (i, sw) in swatches.enumerated() {
        let x = padX + i * (swW + gap)
        pqColor(sw.1, sw.2, sw.3).setFill()
        cg.fill(CGRect(x: x, y: 690, width: swW, height: 340))
        (sw.0 as NSString).draw(
          at: CGPoint(x: x + 18, y: 960),
          withAttributes: [
            .font: UIFont.systemFont(ofSize: 30, weight: .bold),
            .foregroundColor: pqColor(0.05, 0.05, 0.06),
          ]
        )
      }

      let title = "HDR PQ CALIBRATION (DISPLAY P3, 0.5x TO 4.0x EDR, \(width)x\(height))"
      (title as NSString).draw(
        at: CGPoint(x: padX, y: 58),
        withAttributes: [
          .font: UIFont.systemFont(ofSize: 44, weight: .semibold),
          .foregroundColor: pqColor(1.0, 1.0, 1.0),
        ]
      )
    }
    guard let raw = img.pngData() else { return nil }
    return injectPngCicpChunk(raw, primaries: 12, transfer: 16)
  }

  @MainActor
  static func generateProceduralBlobs() async -> [ProceduralBlob] {
    if let cached = cachedBlobs { return cached }
    let generated = await Task.detached(priority: .userInitiated) { () -> [ProceduralBlob] in
      var out: [ProceduralBlob] = []
      if let p0 = renderSdrPatternPng(width: 2048, height: 1152, variant: 0) {
        out.append(ProceduralBlob(sha256: BlobCache.sha256Hex(p0), data: p0))
      }
      if let p1 = renderSdrPatternPng(width: 2048, height: 1152, variant: 1) {
        out.append(ProceduralBlob(sha256: BlobCache.sha256Hex(p1), data: p1))
      }
      if let hdr = renderHdrPqPatternPng(width: 2048, height: 1152) {
        out.append(ProceduralBlob(sha256: BlobCache.sha256Hex(hdr), data: hdr))
      }
      return out
    }.value
    cachedBlobs = generated
    return generated
  }

  /// Hydrate a fresh local-only stress benchmark into `bridge` and seed its procedural blobs into `blobCache`.
  @MainActor
  static func hydrate(
    bridge: CanvasEngineBridge,
    preset: DevStressPreset,
    blobCache: BlobCache = .shared
  ) async {
    let blobs = await generateProceduralBlobs()
    guard !bridge.isDisposed else { return }
    for blob in blobs {
      _ = await blobCache.putLocal(sha256: blob.sha256, data: blob.data)
    }
    guard !bridge.isDisposed else { return }
    let scene = DevStressSceneBuilder.build(preset: preset, blobHashes: blobs.map(\.sha256))
    _ = bridge.receiveSyncMsg(scene.snapshotJson)
    for item in scene.texts {
      bridge.applyTextSplice(nodeId: item.id, start: 0, delLen: 0, insert: item.text, nextCaret: 0)
    }
    _ = bridge.drainSyncOutbox()
    bridge.syncStatus = .online
    bridge.onNeedsRedraw?()
  }
}
