import Foundation
import MetalKit

/// `@MainActor` Metal Slug GPU vector glyph pass (`DRAW_OP_GLYPH = 2`).
/// Maintains incremental append-only `.storageModeShared` curve and acceleration band buffers
/// keyed by `slug_epoch`, `uploadedCurveFloats`, and `uploadedBandU32s`.
@MainActor
final class MetalSlugPass {
  static let floatsPerGlyph = 16
  static let floatsPerCurve = 8
  private static let maxInFlightSlots = 3
  private static let minBufferBytes = 64
  private static let initialBufferBytes = 4096

  private let device: MTLDevice
  private let library: MTLLibrary
  private var pixelFormat: MTLPixelFormat
  private var pipeline: MTLRenderPipelineState
  private var glyphBuffers: [MTLBuffer]
  private var activeGlyphSlot: Int = 0
  private var curveBuffer: MTLBuffer
  private var bandBuffer: MTLBuffer

  private var lastSlugEpoch: UInt64? = nil
  private var uploadedCurveFloats: Int = 0
  private var uploadedBandU32s: Int = 0
  private var preparedGlyphCount: Int = 0

  func debugStats() -> (epoch: UInt64?, glyphCount: Int, curveFloats: Int, bandU32s: Int) {
    (lastSlugEpoch, preparedGlyphCount, uploadedCurveFloats, uploadedBandU32s)
  }

  init?(device: MTLDevice, library: MTLLibrary, pixelFormat: MTLPixelFormat) {
    guard
      let pipelineState = Self.makePipeline(device: device, library: library, pixelFormat: pixelFormat),
      let gBuf0 = device.makeBuffer(length: Self.initialBufferBytes, options: .storageModeShared),
      let gBuf1 = device.makeBuffer(length: Self.initialBufferBytes, options: .storageModeShared),
      let gBuf2 = device.makeBuffer(length: Self.initialBufferBytes, options: .storageModeShared),
      let cBuf = device.makeBuffer(length: Self.initialBufferBytes, options: .storageModeShared),
      let bBuf = device.makeBuffer(length: Self.initialBufferBytes, options: .storageModeShared)
    else {
      return nil
    }

    self.device = device
    self.library = library
    self.pixelFormat = pixelFormat
    self.pipeline = pipelineState
    self.glyphBuffers = [gBuf0, gBuf1, gBuf2]
    self.curveBuffer = cBuf
    self.bandBuffer = bBuf
  }

  func setTargetPixelFormat(_ format: MTLPixelFormat) {
    guard format != pixelFormat,
      let next = Self.makePipeline(device: device, library: library, pixelFormat: format)
    else { return }
    pixelFormat = format
    pipeline = next
  }

  private static func makePipeline(
    device: MTLDevice,
    library: MTLLibrary,
    pixelFormat: MTLPixelFormat
  ) -> MTLRenderPipelineState? {
    guard
      let vsFunc = library.makeFunction(name: "slug_vs"),
      let fsFunc = library.makeFunction(name: "slug_fs")
    else {
      return nil
    }
    let desc = MTLRenderPipelineDescriptor()
    desc.vertexFunction = vsFunc
    desc.fragmentFunction = fsFunc
    let att = desc.colorAttachments[0]
    att?.pixelFormat = pixelFormat
    att?.isBlendingEnabled = true
    att?.rgbBlendOperation = .add
    att?.alphaBlendOperation = .add
    att?.sourceRGBBlendFactor = .sourceAlpha
    att?.destinationRGBBlendFactor = .oneMinusSourceAlpha
    att?.sourceAlphaBlendFactor = .one
    att?.destinationAlphaBlendFactor = .oneMinusSourceAlpha
    return try? device.makeRenderPipelineState(descriptor: desc)
  }

  func prepareFrame(frame: CanvasFrameView, slotIndex: Int = 0) {
    let slot = ((slotIndex % Self.maxInFlightSlots) + Self.maxInFlightSlots) % Self.maxInFlightSlots
    activeGlyphSlot = slot
    let epochChanged = lastSlugEpoch != frame.slug_epoch
    if epochChanged {
      lastSlugEpoch = frame.slug_epoch
      uploadedCurveFloats = 0
      uploadedBandU32s = 0
    }

    let glyphCount = Int(frame.glyph_float_len) / Self.floatsPerGlyph
    if glyphCount > 0, let glyphPtr = frame.glyph_ptr {
      let bytes = glyphCount * Self.floatsPerGlyph * MemoryLayout<Float>.stride
      guard let (gBuf, _) = ensureBuffer(&glyphBuffers[slot], bytes: bytes) else {
        preparedGlyphCount = 0
        return
      }
      memcpy(gBuf.contents(), glyphPtr, bytes)
      preparedGlyphCount = glyphCount
    } else {
      preparedGlyphCount = 0
    }

    let curveFloats = Int(frame.slug_curve_float_len)
    if curveFloats == 0 || frame.slug_curve_ptr == nil {
      uploadedCurveFloats = 0
    } else if let curvePtr = frame.slug_curve_ptr {
      let totalBytes = curveFloats * MemoryLayout<Float>.stride
      guard let (cBuf, reallocated) = ensureBuffer(&curveBuffer, bytes: totalBytes) else {
        uploadedCurveFloats = 0
        preparedGlyphCount = 0
        return
      }
      if epochChanged || reallocated || uploadedCurveFloats == 0 || curveFloats < uploadedCurveFloats {
        memcpy(cBuf.contents(), curvePtr, totalBytes)
        uploadedCurveFloats = curveFloats
      } else if curveFloats > uploadedCurveFloats {
        let prevBytes = uploadedCurveFloats * MemoryLayout<Float>.stride
        let deltaBytes = (curveFloats - uploadedCurveFloats) * MemoryLayout<Float>.stride
        memcpy(
          cBuf.contents().advanced(by: prevBytes),
          curvePtr.advanced(by: uploadedCurveFloats),
          deltaBytes
        )
        uploadedCurveFloats = curveFloats
      }
    }

    let bandU32s = Int(frame.slug_band_u32_len)
    if bandU32s == 0 || frame.slug_band_ptr == nil {
      uploadedBandU32s = 0
    } else if let bandPtr = frame.slug_band_ptr {
      let totalBytes = bandU32s * MemoryLayout<UInt32>.stride
      guard let (bBuf, reallocated) = ensureBuffer(&bandBuffer, bytes: totalBytes) else {
        uploadedBandU32s = 0
        preparedGlyphCount = 0
        return
      }
      if epochChanged || reallocated || uploadedBandU32s == 0 || bandU32s < uploadedBandU32s {
        memcpy(bBuf.contents(), bandPtr, totalBytes)
        uploadedBandU32s = bandU32s
      } else if bandU32s > uploadedBandU32s {
        let prevBytes = uploadedBandU32s * MemoryLayout<UInt32>.stride
        let deltaBytes = (bandU32s - uploadedBandU32s) * MemoryLayout<UInt32>.stride
        memcpy(
          bBuf.contents().advanced(by: prevBytes),
          bandPtr.advanced(by: uploadedBandU32s),
          deltaBytes
        )
        uploadedBandU32s = bandU32s
      }
    }
  }

  func encode(
    enc: MTLRenderCommandEncoder,
    uniformsBytes: UnsafeRawPointer,
    uniformsLength: Int,
    startGlyph: Int,
    glyphCount: Int
  ) {
    guard glyphCount > 0,
      startGlyph >= 0,
      startGlyph + glyphCount <= preparedGlyphCount
    else {
      return
    }
    enc.setRenderPipelineState(pipeline)
    enc.setVertexBytes(uniformsBytes, length: uniformsLength, index: 0)
    enc.setFragmentBytes(uniformsBytes, length: uniformsLength, index: 0)
    enc.setVertexBuffer(glyphBuffers[activeGlyphSlot], offset: 0, index: 1)
    enc.setFragmentBuffer(curveBuffer, offset: 0, index: 1)
    enc.setFragmentBuffer(bandBuffer, offset: 0, index: 2)
    enc.drawPrimitives(
      type: .triangle,
      vertexStart: 0,
      vertexCount: 6,
      instanceCount: glyphCount,
      baseInstance: startGlyph
    )
  }

  private func ensureBuffer(
    _ slot: inout MTLBuffer,
    bytes: Int
  ) -> (buffer: MTLBuffer, reallocated: Bool)? {
    let required = max(Self.minBufferBytes, bytes)
    if slot.length >= required {
      return (slot, false)
    }
    var capacity = max(Self.initialBufferBytes, slot.length)
    while capacity < required { capacity *= 2 }
    guard let next = device.makeBuffer(length: capacity, options: .storageModeShared) else {
      return nil
    }
    slot = next
    return (next, true)
  }
}
