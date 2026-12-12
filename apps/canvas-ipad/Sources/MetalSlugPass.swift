import Foundation
import MetalKit

/// `@MainActor` Metal Slug GPU vector glyph pass (`DRAW_OP_GLYPH = 2`).
/// Maintains incremental append-only `.storageModeShared` curve and acceleration band buffers
/// keyed by `slug_epoch`, `uploadedCurveFloats`, and `uploadedBandU32s`.
@MainActor
final class MetalSlugPass {
  static let floatsPerGlyph = 16
  static let floatsPerCurve = 8
  private static let initialBufferBytes = 4096

  private let device: MTLDevice
  private let library: MTLLibrary
  private var pixelFormat: MTLPixelFormat
  private var pipeline: MTLRenderPipelineState
  private var glyphRing = PrefixTailRingBuffer()
  private var activeGlyphBuffer: MTLBuffer?
  private var curveBuffer: MTLBuffer?
  private var bandBuffer: MTLBuffer?

  private var lastSlugEpoch: UInt64? = nil
  private var uploadedCurveFloats: Int = 0
  private var uploadedBandU32s: Int = 0
  private var preparedGlyphCount: Int = 0

  func debugStats() -> (epoch: UInt64?, glyphCount: Int, curveFloats: Int, bandU32s: Int) {
    (lastSlugEpoch, preparedGlyphCount, uploadedCurveFloats, uploadedBandU32s)
  }

  init?(device: MTLDevice, library: MTLLibrary, pixelFormat: MTLPixelFormat) {
    guard
      let pipelineState = MetalCanvasPipelines.makePipeline(
        device: device, library: library, vs: "slug_vs", fs: "slug_fs",
        format: pixelFormat, blend: .straightAlpha
      ),
      let cBuf = device.makeBuffer(length: Self.initialBufferBytes, options: .storageModeShared),
      let bBuf = device.makeBuffer(length: Self.initialBufferBytes, options: .storageModeShared)
    else {
      return nil
    }

    self.device = device
    self.library = library
    self.pixelFormat = pixelFormat
    self.pipeline = pipelineState
    self.curveBuffer = cBuf
    self.bandBuffer = bBuf
  }

  func setTargetPixelFormat(_ format: MTLPixelFormat) {
    guard format != pixelFormat,
      let next = MetalCanvasPipelines.makePipeline(
        device: device, library: library, vs: "slug_vs", fs: "slug_fs",
        format: format, blend: .straightAlpha
      )
    else { return }
    pixelFormat = format
    pipeline = next
  }

  func prepareFrame(frame: CanvasFrameView, slotIndex: Int = 0) {
    let epochChanged = lastSlugEpoch != frame.slug_epoch
    if epochChanged {
      lastSlugEpoch = frame.slug_epoch
      uploadedCurveFloats = 0
      uploadedBandU32s = 0
    }

    let glyphCount = Int(frame.glyph_float_len) / Self.floatsPerGlyph
    if glyphCount > 0,
      let gBuf = glyphRing.upload(
        device: device, slot: slotIndex, ptr: frame.glyph_ptr,
        baseFloats: Int(frame.glyph_float_len),
        staticFloats: Int(frame.static_glyph_float_len),
        staticEpoch: frame.static_epoch
      )
    {
      activeGlyphBuffer = gBuf
      preparedGlyphCount = glyphCount
    } else {
      activeGlyphBuffer = nil
      preparedGlyphCount = 0
    }

    if !uploadAppendOnly(
      buffer: &curveBuffer,
      uploaded: &uploadedCurveFloats,
      ptr: frame.slug_curve_ptr,
      count: Int(frame.slug_curve_float_len),
      epochChanged: epochChanged
    ) {
      preparedGlyphCount = 0
      return
    }
    if !uploadAppendOnly(
      buffer: &bandBuffer,
      uploaded: &uploadedBandU32s,
      ptr: frame.slug_band_ptr,
      count: Int(frame.slug_band_u32_len),
      epochChanged: epochChanged
    ) {
      preparedGlyphCount = 0
    }
  }

  private func uploadAppendOnly<T>(
    buffer: inout MTLBuffer?,
    uploaded: inout Int,
    ptr: UnsafePointer<T>?,
    count: Int,
    epochChanged: Bool
  ) -> Bool {
    guard count > 0, let ptr else {
      uploaded = 0
      return true
    }
    let totalBytes = count * MemoryLayout<T>.stride
    guard let (buf, reallocated) = ensureSharedMetalBuffer(
      &buffer, device: device, bytes: totalBytes, minCapacity: Self.initialBufferBytes
    ) else {
      uploaded = 0
      return false
    }
    if epochChanged || reallocated || uploaded == 0 || count < uploaded {
      memcpy(buf.contents(), ptr, totalBytes)
    } else if count > uploaded {
      let prevBytes = uploaded * MemoryLayout<T>.stride
      memcpy(
        buf.contents().advanced(by: prevBytes),
        ptr.advanced(by: uploaded),
        (count - uploaded) * MemoryLayout<T>.stride
      )
    }
    uploaded = count
    return true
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
      startGlyph + glyphCount <= preparedGlyphCount,
      let glyphBuf = activeGlyphBuffer,
      let curveBuffer,
      let bandBuffer
    else {
      return
    }
    enc.setRenderPipelineState(pipeline)
    enc.setVertexBytes(uniformsBytes, length: uniformsLength, index: 0)
    enc.setFragmentBytes(uniformsBytes, length: uniformsLength, index: 0)
    enc.setVertexBuffer(glyphBuf, offset: 0, index: 1)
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
}
