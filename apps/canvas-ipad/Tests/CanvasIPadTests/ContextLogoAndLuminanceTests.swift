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
    XCTAssertEqual(BackdropLuminanceProbe.lumaGridSize, 32)
    let grid = [UInt8](repeating: 255, count: BackdropLuminanceProbe.lumaGridSize * BackdropLuminanceProbe.lumaGridSize)
    XCTAssertEqual(BackdropLuminanceProbe.sampleLumaGrid(grid, u: 0.5, v: 0.5), 1.0, accuracy: 1e-4)

    let darkGrid = [UInt8](repeating: 0, count: BackdropLuminanceProbe.lumaGridSize * BackdropLuminanceProbe.lumaGridSize)
    XCTAssertEqual(BackdropLuminanceProbe.sampleLumaGrid(darkGrid, u: 0.5, v: 0.5), 0.0, accuracy: 1e-4)
  }

  func testLiveWidgetUvRectRemapsSampleUvIntoSlice() {
    let slice = LiveWidgetUvRect(u0: 0.5, v0: 0.5, u1: 1.0, v1: 1.0)
    let (u, v) = slice.remapSampleUv(u: 0.6, v: 0.75)
    XCTAssertEqual(Double(u), 0.2, accuracy: 1e-5)
    XCTAssertEqual(Double(v), 0.5, accuracy: 1e-5)
  }

  func testLogoBackdropStateGatesInteractiveWritesOnPolarityFlip() {
    let state = LogoBackdropState()
    // Initial dark canvas sample while dragging writes once.
    state.publishEvaluatedLuminance(0.16, isDark: true, themeChanged: true, isInteracting: true)
    XCTAssertEqual(state.luminance ?? -1, 0.16, accuracy: 1e-4)

    // Moderate brightness change that does NOT flip Porcelain -> Obsidian skips observable write during drag.
    state.publishEvaluatedLuminance(0.35, isDark: true, themeChanged: false, isInteracting: true)
    XCTAssertEqual(state.luminance ?? -1, 0.16, accuracy: 1e-4)

    // Dragging bright accretion disk under logo crosses hysteresisHigh -> publishes immediately during drag.
    state.publishEvaluatedLuminance(0.88, isDark: true, themeChanged: false, isInteracting: true)
    XCTAssertEqual(state.luminance ?? -1, 0.88, accuracy: 1e-4)

    // Settling at rest (!isInteracting) publishes fine-grained resting luminance updates.
    state.publishEvaluatedLuminance(0.75, isDark: true, themeChanged: false, isInteracting: false)
    XCTAssertEqual(state.luminance ?? -1, 0.75, accuracy: 1e-4)
  }
}
