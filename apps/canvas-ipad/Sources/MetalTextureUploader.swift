import CoreGraphics
import Foundation
import MetalKit

/// Off-main-thread Metal texture upload, GPU mipmap generation, and HDR Display P3 headroom measurement.
enum MetalTextureUploader {
  nonisolated static func estimatedTextureBytes(_ tex: MTLTexture) -> Int {
    let bpp: Int
    switch tex.pixelFormat {
    case .rgba16Float: bpp = 8
    case .rgba32Float: bpp = 16
    default: bpp = 4
    }
    let base = tex.width * tex.height * bpp
    return tex.mipmapLevelCount > 1 ? (base * 4) / 3 : base
  }

  nonisolated static func buildTextureOffMainThread(
    from cgImage: CGImage,
    device: MTLDevice,
    uploadQueue: MTLCommandQueue?,
    isLinearTarget: Bool
  ) -> (MTLTexture, Float)? {
    let rawW = cgImage.width
    let rawH = cgImage.height
    guard rawW > 0, rawH > 0 else { return nil }
    let wideOrHdr = BlobCache.isWideOrHdr(cgImage)
    let maxDim = wideOrHdr ? BlobCache.maxHdrImageDim : BlobCache.maxWorkingImageDim
    let (w, h) = BlobCache.clampedImageSize(width: rawW, height: rawH, maxDim: maxDim)
    let wantsMipmaps = w > 1 || h > 1

    if wideOrHdr,
      let hdrRes = makeExtendedLinearFloatTexture(
        from: cgImage,
        width: w,
        height: h,
        device: device,
        uploadQueue: uploadQueue,
        mipmapped: wantsMipmaps
      )
    {
      if let grid = BackdropLuminanceProbe.extractLumaGrid(from: cgImage) {
        TextureLumaCache.shared.store(grid, for: hdrRes.0)
      }
      return hdrRes
    }

    let bytesPerRow = w * 4
    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
    guard
      let ctx = CGContext(
        data: nil,
        width: w,
        height: h,
        bitsPerComponent: 8,
        bytesPerRow: bytesPerRow,
        space: colorSpace,
        bitmapInfo: bitmapInfo
      ),
      let rawData = ctx.data
    else {
      return nil
    }

    ctx.clear(CGRect(x: 0, y: 0, width: w, height: h))
    ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))

    let pixelFormat: MTLPixelFormat = isLinearTarget ? .bgra8Unorm_srgb : .bgra8Unorm
    let desc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: pixelFormat,
      width: w,
      height: h,
      mipmapped: wantsMipmaps
    )
    desc.storageMode = .shared
    desc.usage = [.shaderRead, .pixelFormatView]
    guard let texture = device.makeTexture(descriptor: desc) else {
      return nil
    }
    texture.replace(
      region: MTLRegionMake2D(0, 0, w, h),
      mipmapLevel: 0,
      withBytes: rawData,
      bytesPerRow: bytesPerRow
    )
    if wantsMipmaps {
      generateMipmapsSync(for: texture, on: uploadQueue)
    }
    if let grid = BackdropLuminanceProbe.extractLumaGrid(from: cgImage) {
      TextureLumaCache.shared.store(grid, for: texture)
    }
    return (texture, 1.0)
  }

  private nonisolated static func generateMipmapsSync(for texture: MTLTexture, on queue: MTLCommandQueue?) {
    guard texture.mipmapLevelCount > 1,
      let cmdBuf = queue?.makeCommandBuffer(),
      let blit = cmdBuf.makeBlitCommandEncoder()
    else {
      return
    }
    blit.generateMipmaps(for: texture)
    blit.endEncoding()
    cmdBuf.commit()
    cmdBuf.waitUntilCompleted()
  }

  private nonisolated static func makeExtendedLinearFloatTexture(
    from cgImage: CGImage,
    width w: Int,
    height h: Int,
    device: MTLDevice,
    uploadQueue: MTLCommandQueue?,
    mipmapped: Bool
  ) -> (MTLTexture, Float)? {
    guard let colorSpace = CGColorSpace(name: CGColorSpace.extendedLinearSRGB) else { return nil }
    let bytesPerRow = w * 8
    let bitmapInfo =
      CGImageAlphaInfo.premultipliedLast.rawValue
      | CGBitmapInfo.floatComponents.rawValue
      | CGBitmapInfo.byteOrder16Little.rawValue
    guard
      let ctx = CGContext(
        data: nil,
        width: w,
        height: h,
        bitsPerComponent: 16,
        bytesPerRow: bytesPerRow,
        space: colorSpace,
        bitmapInfo: bitmapInfo
      ),
      let rawData = ctx.data
    else {
      return nil
    }

    ctx.clear(CGRect(x: 0, y: 0, width: w, height: h))
    ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))

    let measuredPeakP3 = measurePeakDisplayP3Headroom(rawFloat16RGBA: rawData, pixelCount: w * h)
    let rawHeadroom = max(Float(cgImage.contentHeadroom), measuredPeakP3)
    let sourceHeadroom: Float = rawHeadroom > 1.03 ? rawHeadroom : 1.0

    let desc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .rgba16Float,
      width: w,
      height: h,
      mipmapped: mipmapped
    )
    desc.storageMode = .shared
    desc.usage = [.shaderRead, .pixelFormatView]
    guard let texture = device.makeTexture(descriptor: desc) else { return nil }
    texture.replace(
      region: MTLRegionMake2D(0, 0, w, h),
      mipmapLevel: 0,
      withBytes: rawData,
      bytesPerRow: bytesPerRow
    )
    if mipmapped {
      generateMipmapsSync(for: texture, on: uploadQueue)
    }
    return (texture, sourceHeadroom)
  }

  private nonisolated static func measurePeakDisplayP3Headroom(
    rawFloat16RGBA: UnsafeMutableRawPointer,
    pixelCount: Int
  ) -> Float {
    guard pixelCount > 0 else { return 1.0 }
    let ptr = rawFloat16RGBA.assumingMemoryBound(to: Float16.self)
    let stridePx = pixelCount > 1_000_000 ? 4 : 1
    var peakP3: Float = 1.0
    var px = 0
    while px < pixelCount {
      let base = px * 4
      let a = Float(ptr[base + 3])
      if a > 0.01 {
        let invA = 1.0 / a
        let r = Float(ptr[base]) * invA
        let g = Float(ptr[base + 1]) * invA
        let b = Float(ptr[base + 2]) * invA
        let pr = 0.8224620 * r + 0.1775380 * g
        let pg = 0.0331942 * r + 0.9668058 * g
        let pb = 0.0170826 * r + 0.0723974 * g + 0.9105200 * b
        let m = max(pr, max(pg, pb))
        if m.isFinite && m > peakP3 { peakP3 = m }
      }
      px += stridePx
    }
    return min(peakP3, 64.0)
  }
}
