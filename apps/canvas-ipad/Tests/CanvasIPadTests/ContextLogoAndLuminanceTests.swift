import XCTest
@testable import CanvasIPad

@MainActor
final class ContextLogoAndLuminanceTests: XCTestCase {
  func testContextLogoMeshGeneratesFiveLobeClosedBezierAsset() {
    let asset = ContextLogo3DMesh.buildAsset()
    XCTAssertEqual(asset.icons.count, 1)
    XCTAssertEqual(asset.icons.first?.id, "context-logo")
    XCTAssertEqual(asset.beziers.count, 60)
    XCTAssertEqual(asset.chunks.count, 10)
    let geo = Toolbar3DMeshBuilder.build(from: asset)
    XCTAssertGreaterThan(geo.vertCount, 0)
    XCTAssertGreaterThan(geo.idxData.count, 0)
  }

  func testAdaptiveObsidianHysteresisMatchesWebThresholds() {
    XCTAssertEqual(
      BackdropLuminanceProbe.resolveAdaptiveObsidian(luminance: nil, currentObsidian: false, isLightTheme: true),
      true
    )
    XCTAssertEqual(
      BackdropLuminanceProbe.resolveAdaptiveObsidian(luminance: 0.85, currentObsidian: false, isLightTheme: false),
      true
    )
    XCTAssertEqual(
      BackdropLuminanceProbe.resolveAdaptiveObsidian(luminance: 0.50, currentObsidian: true, isLightTheme: true),
      true
    )
    XCTAssertEqual(
      BackdropLuminanceProbe.resolveAdaptiveObsidian(luminance: 0.50, currentObsidian: false, isLightTheme: false),
      false
    )
    XCTAssertEqual(
      BackdropLuminanceProbe.resolveAdaptiveObsidian(luminance: 0.20, currentObsidian: true, isLightTheme: true),
      false
    )
  }

  func testSampleLumaGridInterpolatesCleanly() {
    let grid = [UInt8](repeating: 255, count: BackdropLuminanceProbe.lumaGridSize * BackdropLuminanceProbe.lumaGridSize)
    XCTAssertEqual(BackdropLuminanceProbe.sampleLumaGrid(grid, u: 0.5, v: 0.5), 1.0, accuracy: 1e-4)

    let darkGrid = [UInt8](repeating: 0, count: BackdropLuminanceProbe.lumaGridSize * BackdropLuminanceProbe.lumaGridSize)
    XCTAssertEqual(BackdropLuminanceProbe.sampleLumaGrid(darkGrid, u: 0.5, v: 0.5), 0.0, accuracy: 1e-4)
  }
}
