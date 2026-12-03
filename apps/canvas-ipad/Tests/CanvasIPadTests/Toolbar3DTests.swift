import Foundation
import Metal
import simd
import XCTest
@testable import CanvasIPad

final class Toolbar3DTests: XCTestCase {
  func testBundledBezierAssetBuildsAllTwelveIconMeshes() throws {
    let asset = try XCTUnwrap(ToolbarIconsAsset.loadBundled(), "toolbar-icons-bezier.json must be bundled")
    XCTAssertEqual(asset.icons.count, 12)
    XCTAssertEqual(
      asset.icons.map(\.id),
      ["select", "lasso", "hand", "text", "card", "section", "connector", "ink", "eraser", "media", "website", "plus"]
    )

    let geo = Toolbar3DMeshBuilder.build(from: asset)
    XCTAssertGreaterThan(geo.vertCount, 5_000)
    XCTAssertEqual(geo.ranges.count, 12)
    for rg in geo.ranges {
      XCTAssertGreaterThan(rg.indexCount, 100, "Icon \(rg.id) mesh unexpectedly empty")
    }

    let packed = Toolbar3DMeshBuilder.packBakeData(from: asset)
    XCTAssertEqual(packed.bezierFloats.count, asset.beziers.count * 12)
    XCTAssertEqual(packed.chunkFloats.count, asset.chunks.count * 8)
    XCTAssertEqual(packed.tileFloats.count, asset.icons.count * 8)
  }

  func testPhysicsSettlesAndHonorsReduceMotion() throws {
    let asset = try XCTUnwrap(ToolbarIconsAsset.loadBundled())
    let icon = try XCTUnwrap(asset.icons.first)
    let metric = ToolbarButtonMetric(cx: 60, cy: 60, quadSz: 54, dockCx: 24, dockCy: 24, size: 48)
    var out = [Float](repeating: 0, count: asset.icons.count * 24)

    var spring = ToolbarIconSpring()
    spring.snapIdleInitial()
    let reducePtr = ToolbarPointerState(
      pointerX: 30,
      pointerY: 10,
      pointerNear: true,
      activeIdx: 0,
      hoverIdx: 0,
      canvasPtW: 500,
      canvasPtH: 120,
      canvasPxW: 1000,
      reduceMotion: true
    )
    let movingReduced = Toolbar3DPhysics.stepAndPackIcon(
      index: 0,
      icon: icon,
      spring: &spring,
      metric: metric,
      ptr: reducePtr,
      dt: 1.0 / 60.0,
      out: &out
    )
    XCTAssertFalse(movingReduced, "Reduce Motion must snap immediately with zero spring oscillation")
    XCTAssertEqual(spring.rx.v, 0, accuracy: 1e-5)
    XCTAssertEqual(spring.ry.v, 0, accuracy: 1e-5)
    XCTAssertEqual(spring.inv.v, 1.0, accuracy: 1e-5)
    XCTAssertEqual(spring.awake.v, 1.0, accuracy: 1e-5)

    // Standard spring settles cleanly within 2 seconds so GPU returns to 0 FPS idle.
    var liveSpring = ToolbarIconSpring()
    liveSpring.snapIdleInitial()
    let livePtr = ToolbarPointerState(
      pointerX: 24,
      pointerY: 24,
      pointerNear: false,
      activeIdx: 0,
      hoverIdx: -1,
      canvasPtW: 500,
      canvasPtH: 120,
      canvasPxW: 1000,
      reduceMotion: false
    )
    var stillMoving = true
    for _ in 0..<180 {
      stillMoving = Toolbar3DPhysics.stepAndPackIcon(
        index: 0,
        icon: icon,
        spring: &liveSpring,
        metric: metric,
        ptr: livePtr,
        dt: 1.0 / 60.0,
        out: &out
      )
      if !stillMoving { break }
    }
    XCTAssertFalse(stillMoving, "Spring should settle to idle (0 FPS) within 3 seconds")
  }

  func testMetalToolbarShadersCompileIntoDefaultLibrary() throws {
    guard let device = MTLCreateSystemDefaultDevice(), let library = device.makeDefaultLibrary() else {
      throw XCTSkip("Metal default library unavailable in test host")
    }
    for fnName in [
      "vs_toolbar_bake",
      "fs_toolbar_bake_shadow",
      "cs_toolbar_bake_verts",
      "vs_toolbar_shadow",
      "fs_toolbar_shadow",
      "vs_toolbar_mesh",
      "fs_toolbar_mesh",
    ] {
      XCTAssertNotNil(library.makeFunction(name: fnName), "Missing Metal shader function \(fnName)")
    }
  }

  @MainActor
  func testSharedEngineSelectiveDirtyRedrawAndMsaaTarget() throws {
    guard let engine = Toolbar3DMetalEngine(initialActiveIdx: 0, isLightTheme: true, reduceMotion: true) else {
      throw XCTSkip("Metal engine unavailable in test host")
    }
    defer { engine.invalidate() }

    XCTAssertEqual(engine.iconCount, 12)
    XCTAssertTrue(engine.ensureMsaaTargets(sidePx: 144), "Shared single-tile MSAA target must allocate")

    // Initial tick marks all 12 icons dirty; step once with no layers attached then clear by simulating settled active switch.
    let initial = engine.computeDirtyIndices(dt: 1.0 / 60.0)
    XCTAssertEqual(initial.dirty.count, 12)

    // Register 12 real CAMetalLayers, render initial frame, then confirm idle -> 0 dirty icons.
    let layers = (0..<12).map { _ in CAMetalLayer() }
    for (idx, layer) in layers.enumerated() {
      layer.frame = CGRect(x: 0, y: 0, width: 72, height: 72)
      engine.registerLayer(layer, for: idx, scale: 2)
    }
    engine.stepFrame()
    XCTAssertEqual(engine.lastEncodedIconCount, 12)

    // Dock orientation change (horizontal -> vertical) at same tileSize requires 0 Metal redraws.
    engine.updateLayout(tileSize: 48, podGap: 8, isVertical: true)
    let afterEdgeMorph = engine.computeDirtyIndices(dt: 1.0 / 60.0)
    XCTAssertTrue(afterEdgeMorph.dirty.isEmpty, "Orientation morph must trigger 0 Metal icon redraws")

    // Switching active tool from 0 -> 7 marks ONLY [0, 7] dirty (selective redraw, not all 12).
    engine.updateState(
      activeIdx: 7,
      hoverIdx: -1,
      pressedIdx: nil,
      pointerPos: nil,
      isLightTheme: true,
      reduceMotion: true,
      isSceneActive: true
    )
    let selective = engine.computeDirtyIndices(dt: 1.0 / 60.0)
    XCTAssertEqual(selective.dirty, [0, 7], "Active tool switch should redraw only old and new active icons")
  }

  func testIslandPodsDockGeometryMatchesHorizontalAndVerticalSymmetry() {
    for idx in 0..<12 {
      let h = IslandPodsDockGeometry.buttonCenter(index: idx, isVertical: false, tileSize: 48, podGap: 8)
      let v = IslandPodsDockGeometry.buttonCenter(index: idx, isVertical: true, tileSize: 48, podGap: 8)
      XCTAssertEqual(h.x, v.y, accuracy: 0.01)
      XCTAssertEqual(h.y, v.x, accuracy: 0.01)
      XCTAssertEqual(
        IslandPodsDockGeometry.hitTestButton(at: h, isVertical: false, tileSize: 48, podGap: 8),
        idx
      )
      XCTAssertEqual(
        IslandPodsDockGeometry.hitTestButton(at: v, isVertical: true, tileSize: 48, podGap: 8),
        idx
      )
    }
    XCTAssertEqual(IslandPodsDockGeometry.hitTestButton(at: CGPoint(x: -10, y: -10), isVertical: false, tileSize: 48, podGap: 8), -1)
  }
}
