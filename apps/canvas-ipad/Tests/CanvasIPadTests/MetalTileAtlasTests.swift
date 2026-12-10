import Metal
import XCTest
import simd

@testable import CanvasIPad

@MainActor
final class MetalTileAtlasTests: XCTestCase {
  func testTileAtlasLazilyAllocatesAndRebuildsOnFormatSwitch() throws {
    guard let device = MTLCreateSystemDefaultDevice() else {
      throw XCTSkip("Metal device unavailable")
    }
    let atlas = MetalTileAtlas(device: device, pixelFormat: .bgra8Unorm, capacity: 8)
    XCTAssertFalse(atlas.isAllocated)
    XCTAssertFalse(atlas.setTargetPixelFormat(.rgba16Float))
    XCTAssertFalse(atlas.isAllocated)

    let layer0 = try XCTUnwrap(atlas.layerView(for: 0))
    XCTAssertTrue(atlas.isAllocated)
    XCTAssertEqual(layer0.width, MetalTileAtlas.tilePx)
    XCTAssertEqual(layer0.height, MetalTileAtlas.tilePx)
    XCTAssertEqual(layer0.pixelFormat, .rgba16Float)

    let layer0Again = try XCTUnwrap(atlas.layerView(for: 0))
    XCTAssertTrue(layer0 === layer0Again)

    XCTAssertTrue(atlas.setTargetPixelFormat(.bgra8Unorm))
    XCTAssertFalse(atlas.isAllocated)

    let rebuilt = try XCTUnwrap(atlas.layerView(for: 2))
    XCTAssertEqual(rebuilt.pixelFormat, .bgra8Unorm)
  }

  func testTileCompositePipelineBakesAndCompositesPremultipliedLayerOnMetalGPU() throws {
    guard let device = MTLCreateSystemDefaultDevice(),
      let queue = device.makeCommandQueue(),
      let library = device.makeDefaultLibrary(),
      let pipelines = MetalCanvasPipelines(device: device, library: library, pixelFormat: .bgra8Unorm)
    else {
      throw XCTSkip("Metal GPU pipeline unavailable")
    }
    let atlas = MetalTileAtlas(device: device, pixelFormat: .bgra8Unorm, capacity: 4)
    let layerTex = try XCTUnwrap(atlas.layerView(for: 1))

    // Render a solid teal rect into tile layer 1, then composite layer 1 onto a 512x512 output texture.
    let outDesc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .bgra8Unorm, width: 512, height: 512, mipmapped: false
    )
    outDesc.usage = [.renderTarget, .shaderRead]
    outDesc.storageMode = .shared
    let outTex = try XCTUnwrap(device.makeTexture(descriptor: outDesc))

    var uniforms = CameraUniforms(
      origin: .zero, viewport: SIMD2<Float>(512, 512), zoom: 1.0, dpr: 1.0, isDark: 0.0, isLinear: 0.0
    )
    // RectInstance: origin_rel=(64,64), size=(384,384), color=(0.2,0.6,0.8,1.0), params=(0,0,0,0)
    let rectFloats: [Float] = [64, 64, 384, 384, 0.2, 0.6, 0.8, 1.0, 0, 0, 0, 0]
    let rectBuf = try XCTUnwrap(
      device.makeBuffer(bytes: rectFloats, length: rectFloats.count * MemoryLayout<Float>.stride, options: .storageModeShared)
    )
    // TileQuad covering (0,0)-(512,512) sampling layer 1 with full UV and opacity 1.0
    var tileQuads: [Float] = [0, 0, 512, 512, 0, 0, 1, 1, 1, 1, 0, 0]

    let cmdBuf = try XCTUnwrap(queue.makeCommandBuffer())
    let bakeEnc = try XCTUnwrap(atlas.makeBakePassEncoder(cmdBuf: cmdBuf, layerTex: layerTex))
    bakeEnc.setRenderPipelineState(pipelines.rect)
    bakeEnc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
    bakeEnc.setVertexBuffer(rectBuf, offset: 0, index: 1)
    bakeEnc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: 1)
    bakeEnc.endEncoding()

    let mainPass = MTLRenderPassDescriptor()
    mainPass.colorAttachments[0].texture = outTex
    mainPass.colorAttachments[0].loadAction = .clear
    mainPass.colorAttachments[0].storeAction = .store
    mainPass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 1)
    let mainEnc = try XCTUnwrap(cmdBuf.makeRenderCommandEncoder(descriptor: mainPass))
    tileQuads.withUnsafeMutableBufferPointer { buf in
      let frame = CanvasFrameView(
        origin_x: 0, origin_y: 0, zoom: 1,
        rect_ptr: nil, rect_float_len: 0, ink_ptr: nil, ink_float_len: 0,
        draw_op_ptr: nil, draw_op_float_len: 0, node_count: 0, tool_mode: 0, eraser_mode: 0,
        active_pen_width: 4, active_eraser_radius: 16, active_color_r: 0, active_color_g: 0,
        active_color_b: 0, active_color_a: 1, can_undo: false, can_redo: false,
        glyph_ptr: nil, glyph_float_len: 0, slug_curve_ptr: nil, slug_curve_float_len: 0,
        slug_band_ptr: nil, slug_band_u32_len: 0, slug_epoch: 0,
        image_quad_ptr: nil, image_quad_float_len: 0, image_assets_epoch: 0,
        anchor_offset_rel_x: 0, anchor_offset_rel_y: 0, static_epoch: 0,
        static_rect_float_len: 0, static_ink_float_len: 0, static_glyph_float_len: 0,
        static_image_quad_float_len: 0, tile_composite_ptr: buf.baseAddress,
        tile_composite_float_len: buf.count, pending_tile_bake_count: 0
      )
      atlas.encodeComposite(enc: mainEnc, uniforms: &uniforms, frame: frame, slotIndex: 0, pipelines: pipelines)
    }
    mainEnc.endEncoding()
    cmdBuf.commit()
    cmdBuf.waitUntilCompleted()

    var centerPixel = [UInt8](repeating: 0, count: 4)
    outTex.getBytes(&centerPixel, bytesPerRow: 512 * 4, from: MTLRegionMake2D(256, 256, 1, 1), mipmapLevel: 0)
    var cornerPixel = [UInt8](repeating: 0, count: 4)
    outTex.getBytes(&cornerPixel, bytesPerRow: 512 * 4, from: MTLRegionMake2D(4, 4, 1, 1), mipmapLevel: 0)

    // BGRA8Unorm: center should be bright teal (B > G > R > 0), corner stays cleared black.
    XCTAssertGreaterThan(centerPixel[0], 180)
    XCTAssertGreaterThan(centerPixel[1], 130)
    XCTAssertGreaterThan(centerPixel[2], 30)
    XCTAssertEqual(cornerPixel[0], 0)
    XCTAssertEqual(cornerPixel[1], 0)
    XCTAssertEqual(cornerPixel[2], 0)
  }
}
