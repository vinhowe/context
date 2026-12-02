import Foundation

extension CanvasEngineBridge {
  // MARK: - Snapshot Helpers (Unit Tests & Diagnostics)

  func prepareFrameSnapshot(
    viewportW: Double,
    viewportH: Double,
    dpr: Double? = nil,
    isDark: Bool = true
  ) -> CanvasFrameSnapshot {
    let view = prepareFrame(viewportW: viewportW, viewportH: viewportH, dpr: dpr, isDark: isDark)
    return Self.snapshot(from: view)
  }

  func prepareSlugPass(
    _ slugPass: MetalSlugPass,
    viewportW: Double,
    viewportH: Double,
    dpr: Double? = nil,
    isDark: Bool = true
  ) -> CanvasFrameSnapshot {
    let view = prepareFrame(viewportW: viewportW, viewportH: viewportH, dpr: dpr, isDark: isDark)
    slugPass.prepareFrame(frame: view)
    return Self.snapshot(from: view)
  }

  func prepareImagePass(
    _ imagePass: MetalImagePass,
    viewportW: Double,
    viewportH: Double,
    dpr: Double? = nil,
    isDark: Bool = true
  ) -> CanvasFrameSnapshot {
    let view = prepareFrame(viewportW: viewportW, viewportH: viewportH, dpr: dpr, isDark: isDark)
    let assets =
      (view.image_assets_epoch > 0 || view.image_quad_float_len > 0)
      ? imageAssets(forEpoch: view.image_assets_epoch)
      : []
    imagePass.prepareFrame(frame: view, assets: assets)
    return Self.snapshot(from: view)
  }

  private static func snapshot(from view: CanvasFrameView) -> CanvasFrameSnapshot {
    CanvasFrameSnapshot(
      originX: view.origin_x,
      originY: view.origin_y,
      zoom: view.zoom,
      drawOps: copyFloats(view.draw_op_ptr, count: view.draw_op_float_len),
      rects: copyFloats(view.rect_ptr, count: view.rect_float_len),
      ink: copyFloats(view.ink_ptr, count: view.ink_float_len),
      glyphs: copyFloats(view.glyph_ptr, count: view.glyph_float_len),
      slugCurves: copyFloats(view.slug_curve_ptr, count: view.slug_curve_float_len),
      slugBands: copyUInt32s(view.slug_band_ptr, count: view.slug_band_u32_len),
      slugEpoch: view.slug_epoch,
      imageQuads: copyFloats(view.image_quad_ptr, count: view.image_quad_float_len),
      imageAssetsEpoch: view.image_assets_epoch,
      nodeCount: Int(view.node_count),
      canUndo: view.can_undo,
      canRedo: view.can_redo
    )
  }

  private static func copyFloats(_ ptr: UnsafePointer<Float>?, count: Int) -> [Float] {
    guard let ptr, count > 0 else { return [] }
    return Array(UnsafeBufferPointer(start: ptr, count: count))
  }

  private static func copyUInt32s(_ ptr: UnsafePointer<UInt32>?, count: Int) -> [UInt32] {
    guard let ptr, count > 0 else { return [] }
    return Array(UnsafeBufferPointer(start: ptr, count: count))
  }
}
