import CoreGraphics
import Foundation
import ImageIO
import UIKit

struct DecodedPhotoImage {
  let cgImage: CGImage
  /// True when the decoded image already reached either native source resolution or the HDR/working ceiling.
  let reachedCeiling: Bool
}

extension BlobCache {
  nonisolated static let maxWorkingImageDim = 4096
  nonisolated static let maxHdrImageDim = 2048

  nonisolated static func isWideOrHdr(_ cgImage: CGImage) -> Bool {
    if cgImage.bitsPerComponent > 8 { return true }
    if cgImage.contentHeadroom > 1.0 { return true }
    guard let cs = cgImage.colorSpace else { return false }
    if CGColorSpaceUsesExtendedRange(cs) || CGColorSpaceUsesITUR_2100TF(cs) || cs.isWideGamutRGB {
      return true
    }
    if let name = cs.name, name != CGColorSpace.sRGB { return true }
    return false
  }

  nonisolated static func clampedImageSize(
    width: Int,
    height: Int,
    maxDim: Int = maxWorkingImageDim
  ) -> (Int, Int) {
    guard width > 0, height > 0 else { return (1, 1) }
    let longest = max(width, height)
    guard longest > maxDim else { return (width, height) }
    let scale = Double(maxDim) / Double(longest)
    return (
      max(1, Int((Double(width) * scale).rounded())),
      max(1, Int((Double(height) * scale).rounded()))
    )
  }

  private nonisolated static func hasWideOrHdrProperties(
    src: CGImageSource,
    props: [CFString: Any]?
  ) -> Bool {
    if (props?[kCGImagePropertyDepth] as? Int ?? 8) > 8 { return true }
    if CGImageSourceCopyAuxiliaryDataInfoAtIndex(src, 0, kCGImageAuxiliaryDataTypeHDRGainMap) != nil {
      return true
    }
    if CGImageSourceCopyAuxiliaryDataInfoAtIndex(src, 0, kCGImageAuxiliaryDataTypeISOGainMap) != nil {
      return true
    }
    if let profile = props?[kCGImagePropertyProfileName] as? String {
      let lower = profile.lowercased()
      if lower.contains("p3") || lower.contains("hdr") || lower.contains("2020")
        || lower.contains("2100") || lower.contains("pq") || lower.contains("hlg")
      {
        return true
      }
    }
    return false
  }

  private nonisolated static func orientCGImage(_ cg: CGImage, orientation: UInt32) -> CGImage? {
    let srcW = cg.width
    let srcH = cg.height
    guard srcW > 0, srcH > 0 else { return nil }
    let swapsAxes = orientation >= 5 && orientation <= 8
    let rawDstW = swapsAxes ? srcH : srcW
    let rawDstH = swapsAxes ? srcW : srcH
    let wideOrHdr = isWideOrHdr(cg)
    let (dstW, dstH) = clampedImageSize(
      width: rawDstW,
      height: rawDstH,
      maxDim: wideOrHdr ? maxHdrImageDim : maxWorkingImageDim
    )
    let drawW = swapsAxes ? dstH : dstW
    let drawH = swapsAxes ? dstW : dstH

    let ctx: CGContext?
    if wideOrHdr, let extSpace = CGColorSpace(name: CGColorSpace.extendedLinearSRGB) {
      let info =
        CGImageAlphaInfo.premultipliedLast.rawValue
        | CGBitmapInfo.floatComponents.rawValue
        | CGBitmapInfo.byteOrder16Little.rawValue
      ctx = CGContext(
        data: nil,
        width: dstW,
        height: dstH,
        bitsPerComponent: 16,
        bytesPerRow: dstW * 8,
        space: extSpace,
        bitmapInfo: info
      )
    } else {
      let srgb = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
      let info = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
      ctx = CGContext(
        data: nil,
        width: dstW,
        height: dstH,
        bitsPerComponent: 8,
        bytesPerRow: dstW * 4,
        space: srgb,
        bitmapInfo: info
      )
    }
    guard let ctx else { return nil }
    ctx.clear(CGRect(x: 0, y: 0, width: dstW, height: dstH))
    let w = CGFloat(dstW)
    let h = CGFloat(dstH)
    switch orientation {
    case 2:
      ctx.translateBy(x: w, y: 0)
      ctx.scaleBy(x: -1, y: 1)
    case 3:
      ctx.translateBy(x: w, y: h)
      ctx.rotate(by: .pi)
    case 4:
      ctx.translateBy(x: 0, y: h)
      ctx.scaleBy(x: 1, y: -1)
    case 5:
      ctx.translateBy(x: w, y: h)
      ctx.scaleBy(x: -1, y: 1)
      ctx.rotate(by: -.pi / 2)
    case 6:
      ctx.translateBy(x: 0, y: h)
      ctx.rotate(by: -.pi / 2)
    case 7:
      ctx.scaleBy(x: -1, y: 1)
      ctx.rotate(by: .pi / 2)
    case 8:
      ctx.translateBy(x: w, y: 0)
      ctx.rotate(by: .pi / 2)
    default:
      break
    }
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: drawW, height: drawH))
    return ctx.makeImage()
  }

  nonisolated static func decodeOrientedCGImage(
    from data: Data,
    decodeHDR: Bool = true,
    maxPixelSize: Int? = nil
  ) -> CGImage? {
    decodeOrientedCGImageWithMetrics(from: data, decodeHDR: decodeHDR, maxPixelSize: maxPixelSize)?.cgImage
  }

  nonisolated static func decodeOrientedCGImageWithMetrics(
    from data: Data,
    decodeHDR: Bool = true,
    maxPixelSize: Int? = nil
  ) -> DecodedPhotoImage? {
    if let src = CGImageSourceCreateWithData(data as CFData, nil) {
      let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any]
      let nativeW = props?[kCGImagePropertyPixelWidth] as? Int ?? 0
      let nativeH = props?[kCGImagePropertyPixelHeight] as? Int ?? 0
      let rawOrientation = props?[kCGImagePropertyOrientation] as? UInt32
        ?? CGImagePropertyOrientation.up.rawValue
      let defaultCap = hasWideOrHdrProperties(src: src, props: props) ? maxHdrImageDim : maxWorkingImageDim
      let cap = max(1, min(defaultCap, maxPixelSize ?? defaultCap))
      let nativeLongest = max(nativeW, nativeH)
      let reachedCeiling = nativeLongest <= cap || cap >= defaultCap

      // Downsample & orient in a single ImageIO pass whenever the photo exceeds the active LOD cap
      // (avoids allocating full 12-48 MP RGBA16F bitmaps on iPad for large HDR camera photos).
      if nativeLongest > cap {
        var thumbOpts: [CFString: Any] = [
          kCGImageSourceCreateThumbnailFromImageAlways: true,
          kCGImageSourceCreateThumbnailWithTransform: true,
          kCGImageSourceThumbnailMaxPixelSize: cap,
          kCGImageSourceShouldCacheImmediately: true,
        ]
        if decodeHDR {
          thumbOpts[kCGImageSourceDecodeRequest] = kCGImageSourceDecodeToHDR
          if let hdrThumb = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary) {
            return DecodedPhotoImage(cgImage: hdrThumb, reachedCeiling: reachedCeiling)
          }
          thumbOpts.removeValue(forKey: kCGImageSourceDecodeRequest)
        }
        if let thumb = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary) {
          return DecodedPhotoImage(cgImage: thumb, reachedCeiling: reachedCeiling)
        }
      }

      let hdrOptions: [CFString: Any] = [
        kCGImageSourceShouldCacheImmediately: true,
        kCGImageSourceDecodeRequest: kCGImageSourceDecodeToHDR,
      ]
      let baseImage: CGImage? =
        (decodeHDR ? CGImageSourceCreateImageAtIndex(src, 0, hdrOptions as CFDictionary) : nil)
        ?? CGImageSourceCreateImageAtIndex(src, 0, nil)
      if let cg = baseImage {
        if rawOrientation != CGImagePropertyOrientation.up.rawValue,
          let rotated = orientCGImage(cg, orientation: rawOrientation)
        {
          return DecodedPhotoImage(cgImage: rotated, reachedCeiling: true)
        }
        return DecodedPhotoImage(cgImage: cg, reachedCeiling: true)
      }
    }
    guard let fallback = UIImage(data: data)?.cgImage else { return nil }
    return DecodedPhotoImage(cgImage: fallback, reachedCeiling: true)
  }
}
