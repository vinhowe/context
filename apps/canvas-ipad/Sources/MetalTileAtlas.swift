import Foundation
import Metal
import simd

/// Fixed-capacity Apple Silicon Metal `type2DArray` tile pool + single-draw-call premultiplied
/// compositor for the Rust-planned Sparse Quadtree Tile Pyramid.
///
/// The `512 × 512 × capacity` `.private` texture array is lazily allocated on the first tile bake
/// so sparse boards allocate zero tile VRAM.
@MainActor
final class MetalTileAtlas {
  static let defaultCapacity = 48
  static let tilePx = 512
  static let floatsPerQuad = 12
  static let maxBakePerFrame = 2

  private let device: MTLDevice
  let capacity: Int
  private var pixelFormat: MTLPixelFormat
  private var arrayTexture: MTLTexture?
  private var downsampleScratch: MTLTexture?
  private var layerViews: [MTLTexture?]
  private var quadBuffers: [MTLBuffer?] = Array(repeating: nil, count: 9)
  private let bakePassDesc = MTLRenderPassDescriptor()

  init(device: MTLDevice, pixelFormat: MTLPixelFormat, capacity: Int = defaultCapacity) {
    self.device = device
    self.pixelFormat = pixelFormat
    self.capacity = max(1, capacity)
    self.layerViews = Array(repeating: nil, count: self.capacity)
  }

  var isAllocated: Bool { arrayTexture != nil }

  /// Update target pixel format (e.g. SDR <-> EDR/HDR switch). Returns `true` if previously
  /// allocated tiles were released so the caller can call `bridge.invalidateTilePool()`.
  @discardableResult
  func setTargetPixelFormat(_ format: MTLPixelFormat) -> Bool {
    guard format != pixelFormat else { return false }
    pixelFormat = format
    let hadTiles = arrayTexture != nil
    arrayTexture = nil
    downsampleScratch = nil
    layerViews = Array(repeating: nil, count: capacity)
    return hadTiles
  }

  /// Lazily allocate the `512 × 512 × capacity` `type2DArray` texture and return a 2D slice view
  /// for `layer` (allowing seamless reuse of `MetalTranslucentStrokeAtlas` overflow fallback).
  func layerView(for layer: Int) -> MTLTexture? {
    guard let arrayTex = ensureArrayTexture() else { return nil }
    let clamped = max(0, min(capacity - 1, layer))
    if let existing = layerViews[clamped] { return existing }
    let view = arrayTex.makeTextureView(
      pixelFormat: pixelFormat,
      textureType: .type2D,
      levels: 0..<1,
      slices: clamped..<(clamped + 1)
    )
    layerViews[clamped] = view
    return view
  }

  /// Begin a `512 × 512` transparent-clear render pass targeting `layerTex`.
  func makeBakePassEncoder(cmdBuf: MTLCommandBuffer, layerTex: MTLTexture) -> MTLRenderCommandEncoder? {
    bakePassDesc.colorAttachments[0].texture = layerTex
    bakePassDesc.colorAttachments[0].loadAction = .clear
    bakePassDesc.colorAttachments[0].storeAction = .store
    bakePassDesc.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    defer { bakePassDesc.colorAttachments[0].texture = nil }
    return cmdBuf.makeRenderCommandEncoder(descriptor: bakePassDesc)
  }

  /// Bake `bake.layer` via 2×2 GPU downsampling of cached child layers through a `512 × 512` scratch target.
  func encodeDownsample(
    cmdBuf: MTLCommandBuffer,
    uniforms: inout CameraUniforms,
    bake: CanvasTileBakeView,
    slotIndex: Int,
    pipelines: MetalCanvasPipelines
  ) {
    guard let arrayTex = ensureArrayTexture(),
      let scratchTex = ensureDownsampleScratch()
    else { return }
    let targetSlice = max(0, min(capacity - 1, Int(bake.layer)))
    let bakeFrame = Self.frameView(from: bake)
    guard let enc = makeBakePassEncoder(cmdBuf: cmdBuf, layerTex: scratchTex) else { return }
    encodeComposite(
      enc: enc,
      uniforms: &uniforms,
      frame: bakeFrame,
      slotIndex: slotIndex,
      pipelines: pipelines
    )
    enc.endEncoding()
    guard let blit = cmdBuf.makeBlitCommandEncoder() else { return }
    blit.copy(
      from: scratchTex,
      sourceSlice: 0,
      sourceLevel: 0,
      sourceOrigin: MTLOrigin(x: 0, y: 0, z: 0),
      sourceSize: MTLSize(width: Self.tilePx, height: Self.tilePx, depth: 1),
      to: arrayTex,
      destinationSlice: targetSlice,
      destinationLevel: 0,
      destinationOrigin: MTLOrigin(x: 0, y: 0, z: 0)
    )
    blit.endEncoding()
  }

  /// Composite all visible cached tile quads onto the main pass in one instanced draw call.
  func encodeComposite(
    enc: MTLRenderCommandEncoder,
    uniforms: inout CameraUniforms,
    frame: CanvasFrameView,
    slotIndex: Int,
    pipelines: MetalCanvasPipelines
  ) {
    let quadCount = Int(frame.tile_composite_float_len) / Self.floatsPerQuad
    guard quadCount > 0,
      let quadPtr = frame.tile_composite_ptr,
      let arrayTex = arrayTexture
    else { return }
    let slot = ((slotIndex % quadBuffers.count) + quadBuffers.count) % quadBuffers.count
    let bytes = quadCount * Self.floatsPerQuad * MemoryLayout<Float>.stride
    guard let quadBuf = ensureQuadBuffer(slot: slot, bytes: bytes) else { return }
    memcpy(quadBuf.contents(), quadPtr, bytes)

    enc.setRenderPipelineState(pipelines.tileComposite)
    enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
    enc.setVertexBuffer(quadBuf, offset: 0, index: 1)
    enc.setFragmentTexture(arrayTex, index: 0)
    enc.setFragmentSamplerState(pipelines.tileCompositeSampler, index: 0)
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: quadCount)
  }

  /// Build `CameraUniforms` for baking a single `512 × 512` tile layer.
  static func bakeUniforms(for bake: CanvasTileBakeView, isLinearTarget: Bool) -> CameraUniforms {
    CameraUniforms(
      origin: SIMD2<Float>(Float(bake.origin_x), Float(bake.origin_y)),
      viewport: SIMD2<Float>(bake.viewport_w, bake.viewport_h),
      zoom: bake.zoom,
      dpr: bake.dpr,
      isDark: bake.is_dark ? 1.0 : 0.0,
      isLinear: isLinearTarget ? 3.0 : 0.0,
      anchorOffsetRel: .zero
    )
  }

  /// Convert a `CanvasTileBakeView` into a zero-copy `CanvasFrameView` to reuse the main draw pipeline.
  static func frameView(from bake: CanvasTileBakeView) -> CanvasFrameView {
    CanvasFrameView(
      origin_x: bake.origin_x,
      origin_y: bake.origin_y,
      zoom: Double(bake.zoom),
      rect_ptr: bake.rect_ptr,
      rect_float_len: bake.rect_float_len,
      ink_ptr: bake.ink_ptr,
      ink_float_len: bake.ink_float_len,
      draw_op_ptr: bake.draw_op_ptr,
      draw_op_float_len: bake.draw_op_float_len,
      node_count: 0,
      tool_mode: 0,
      eraser_mode: 0,
      active_pen_width: 4.0,
      active_eraser_radius: 16.0,
      active_color_r: 0,
      active_color_g: 0,
      active_color_b: 0,
      active_color_a: 1,
      can_undo: false,
      can_redo: false,
      glyph_ptr: bake.glyph_ptr,
      glyph_float_len: bake.glyph_float_len,
      slug_curve_ptr: bake.slug_curve_ptr,
      slug_curve_float_len: bake.slug_curve_float_len,
      slug_band_ptr: bake.slug_band_ptr,
      slug_band_u32_len: bake.slug_band_u32_len,
      slug_epoch: bake.slug_epoch,
      image_quad_ptr: bake.image_quad_ptr,
      image_quad_float_len: bake.image_quad_float_len,
      image_assets_epoch: bake.image_assets_epoch,
      anchor_offset_rel_x: 0,
      anchor_offset_rel_y: 0,
      static_epoch: 0,
      static_rect_float_len: 0,
      static_ink_float_len: 0,
      static_glyph_float_len: 0,
      static_image_quad_float_len: 0,
      tile_composite_ptr: bake.tile_composite_ptr,
      tile_composite_float_len: bake.tile_composite_float_len,
      pending_tile_bake_count: 0
    )
  }

  private func ensureDownsampleScratch() -> MTLTexture? {
    if let existing = downsampleScratch, existing.pixelFormat == pixelFormat {
      return existing
    }
    let desc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: pixelFormat,
      width: Self.tilePx,
      height: Self.tilePx,
      mipmapped: false
    )
    desc.usage = [.renderTarget]
    desc.storageMode = .private
    guard let tex = device.makeTexture(descriptor: desc) else { return nil }
    downsampleScratch = tex
    return tex
  }

  private func ensureArrayTexture() -> MTLTexture? {
    if let existing = arrayTexture, existing.pixelFormat == pixelFormat {
      return existing
    }
    let desc = MTLTextureDescriptor()
    desc.textureType = .type2DArray
    desc.pixelFormat = pixelFormat
    desc.width = Self.tilePx
    desc.height = Self.tilePx
    desc.arrayLength = capacity
    desc.mipmapLevelCount = 1
    desc.usage = [.renderTarget, .shaderRead]
    desc.storageMode = .private
    guard let tex = device.makeTexture(descriptor: desc) else { return nil }
    arrayTexture = tex
    layerViews = Array(repeating: nil, count: capacity)
    return tex
  }

  private func ensureQuadBuffer(slot: Int, bytes: Int) -> MTLBuffer? {
    if let existing = quadBuffers[slot], existing.length >= bytes {
      return existing
    }
    var cap = max(4096, quadBuffers[slot]?.length ?? 4096)
    while cap < bytes { cap *= 2 }
    guard let buf = device.makeBuffer(length: cap, options: .storageModeShared) else { return nil }
    quadBuffers[slot] = buf
    return buf
  }
}

extension CanvasEngineBridge {
  func setTilePoolCapacity(_ capacity: UInt32) {
    ffi?.setTilePoolCapacity(capacity)
  }

  func invalidateTilePool() {
    ffi?.invalidateTilePool()
  }

  func prepareTileBakeFrame(_ bakeIdx: Int) -> CanvasTileBakeView {
    guard let ffi else {
      return CanvasTileBakeView(
        valid: false, layer: 0, tile_px: 0, origin_x: 0, origin_y: 0,
        viewport_w: 0, viewport_h: 0, zoom: 1, dpr: 1, is_dark: false,
        rect_ptr: nil, rect_float_len: 0, ink_ptr: nil, ink_float_len: 0,
        draw_op_ptr: nil, draw_op_float_len: 0, glyph_ptr: nil, glyph_float_len: 0,
        slug_curve_ptr: nil, slug_curve_float_len: 0, slug_band_ptr: nil, slug_band_u32_len: 0,
        slug_epoch: 0, image_quad_ptr: nil, image_quad_float_len: 0, image_assets_epoch: 0,
        tile_composite_ptr: nil, tile_composite_float_len: 0
      )
    }
    return ffi.prepareTileBakeFrame(bakeIdx: bakeIdx)
  }

  func tileBakeImageAssets() -> [CanvasImageAssetDescriptor] {
    guard let ffi else { return [] }
    return CanvasClientFFI.decodeJSON([CanvasImageAssetDescriptor].self, from: ffi.tileBakeImageAssetsJson()) ?? []
  }
}
