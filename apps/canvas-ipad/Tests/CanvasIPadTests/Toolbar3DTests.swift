import Foundation
import Metal
import simd
import XCTest
@testable import CanvasIPad

final class Toolbar3DTests: XCTestCase {
  func testBundledBezierAssetBuildsAllNineIconMeshes() throws {
    let asset = try XCTUnwrap(ToolbarIconsAsset.loadBundled(), "toolbar-icons-bezier.json must be bundled")
    XCTAssertEqual(asset.icons.count, 9)
    XCTAssertEqual(
      asset.icons.map(\.id),
      ["select", "lasso", "hand", "text", "card", "section", "connector", "ink", "eraser"]
    )

    let geo = Toolbar3DMeshBuilder.build(from: asset)
    XCTAssertGreaterThan(geo.vertCount, 5_000)
    XCTAssertEqual(geo.ranges.count, 9)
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
}
