import CoreGraphics
import SwiftUI
import XCTest
@testable import CanvasIPad

final class ToolbarDockGeometryTests: XCTestCase {
  func testEdgeOrientationAlignmentTooltipsAndPopoverArrowsFaceCanvas() {
    XCTAssertFalse(ToolbarDockEdge.bottom.isVertical)
    XCTAssertEqual(ToolbarDockEdge.bottom.axis, .horizontal)
    XCTAssertEqual(ToolbarDockEdge.bottom.dockAlignment, .bottom)
    XCTAssertEqual(ToolbarDockEdge.bottom.tooltipPlacement, .top)
    XCTAssertEqual(ToolbarDockEdge.bottom.popoverArrowEdge, .bottom)
    XCTAssertEqual(ToolbarDockEdge.bottom.verticalPodAlignment, .center)

    XCTAssertFalse(ToolbarDockEdge.top.isVertical)
    XCTAssertEqual(ToolbarDockEdge.top.axis, .horizontal)
    XCTAssertEqual(ToolbarDockEdge.top.dockAlignment, .top)
    XCTAssertEqual(ToolbarDockEdge.top.tooltipPlacement, .bottom)
    XCTAssertEqual(ToolbarDockEdge.top.popoverArrowEdge, .top)
    XCTAssertEqual(ToolbarDockEdge.top.verticalPodAlignment, .center)

    XCTAssertTrue(ToolbarDockEdge.left.isVertical)
    XCTAssertEqual(ToolbarDockEdge.left.axis, .vertical)
    XCTAssertEqual(ToolbarDockEdge.left.dockAlignment, .leading)
    XCTAssertEqual(ToolbarDockEdge.left.tooltipPlacement, .trailing)
    XCTAssertEqual(ToolbarDockEdge.left.popoverArrowEdge, .leading)
    XCTAssertEqual(ToolbarDockEdge.left.verticalPodAlignment, .leading)

    XCTAssertTrue(ToolbarDockEdge.right.isVertical)
    XCTAssertEqual(ToolbarDockEdge.right.axis, .vertical)
    XCTAssertEqual(ToolbarDockEdge.right.dockAlignment, .trailing)
    XCTAssertEqual(ToolbarDockEdge.right.tooltipPlacement, .leading)
    XCTAssertEqual(ToolbarDockEdge.right.popoverArrowEdge, .trailing)
    XCTAssertEqual(ToolbarDockEdge.right.verticalPodAlignment, .trailing)
  }

  func testDockTileSizeAndThicknessAdaptToCompactSpans() {
    let normal = CGSize(width: 1194, height: 834)
    for edge in ToolbarDockEdge.allCases {
      XCTAssertEqual(ToolbarDockGeometry.dockTileSize(for: edge, in: normal), 48)
      XCTAssertEqual(ToolbarDockGeometry.dockThickness(for: edge, in: normal), 58)
    }

    let shortWide = CGSize(width: 1389, height: 454)
    XCTAssertEqual(ToolbarDockGeometry.dockThickness(for: .left, in: shortWide), 50)
    XCTAssertEqual(ToolbarDockGeometry.dockThickness(for: .right, in: shortWide), 50)
    XCTAssertEqual(ToolbarDockGeometry.dockThickness(for: .bottom, in: shortWide), 58)
    XCTAssertEqual(ToolbarDockGeometry.dockThickness(for: .top, in: shortWide), 58)

    let narrowTall = CGSize(width: 480, height: 1024)
    XCTAssertEqual(ToolbarDockGeometry.dockThickness(for: .bottom, in: narrowTall), 50)
    XCTAssertEqual(ToolbarDockGeometry.dockThickness(for: .top, in: narrowTall), 50)
    XCTAssertEqual(ToolbarDockGeometry.dockThickness(for: .left, in: narrowTall), 58)
    XCTAssertEqual(ToolbarDockGeometry.dockThickness(for: .right, in: narrowTall), 58)
  }

  func testToolConfigPaddingTracksPrimaryDockWithExactChannelGapOnEveryEdge() {
    let dockThickness: CGFloat = 58
    let margin = ToolbarDockGeometry.edgeMargin
    let gap = ToolbarDockGeometry.dockToConfigGap

    // Left edge: primary dock occupies [12, 70], config bar starts at 78 and clears top/bottom chrome.
    let leftDock = ToolbarDockGeometry.dockPadding(for: .left, topFitsInline: true)
    let leftConfig = ToolbarDockGeometry.toolConfigPadding(for: .left, dockThickness: dockThickness)
    XCTAssertEqual(leftDock.leading, margin)
    XCTAssertEqual(leftConfig.leading, margin + dockThickness + gap)
    XCTAssertEqual(leftConfig.top, ToolbarDockGeometry.topBarClearance)
    XCTAssertEqual(leftConfig.bottom, ToolbarDockGeometry.bottomUtilityClearance)
    XCTAssertEqual(leftConfig.trailing, margin)

    // Right edge: symmetric mirror of left edge.
    let rightDock = ToolbarDockGeometry.dockPadding(for: .right, topFitsInline: true)
    let rightConfig = ToolbarDockGeometry.toolConfigPadding(for: .right, dockThickness: dockThickness)
    XCTAssertEqual(rightDock.trailing, margin)
    XCTAssertEqual(rightConfig.trailing, margin + dockThickness + gap)
    XCTAssertEqual(rightConfig.top, ToolbarDockGeometry.topBarClearance)
    XCTAssertEqual(rightConfig.bottom, ToolbarDockGeometry.bottomUtilityClearance)
    XCTAssertEqual(rightConfig.leading, margin)

    // Top edge inline: primary dock at y=12..70, config bar starts at y=78.
    let topInlineDock = ToolbarDockGeometry.dockPadding(for: .top, topFitsInline: true)
    let topInlineConfig = ToolbarDockGeometry.toolConfigPadding(
      for: .top,
      dockThickness: dockThickness,
      topFitsInline: true
    )
    XCTAssertEqual(topInlineDock.top, margin)
    XCTAssertEqual(topInlineConfig.top, margin + dockThickness + gap)
    XCTAssertEqual(topInlineConfig.bottom, 0)

    // Top edge stacked: primary dock at y=64..122, config bar starts at y=130.
    let topStackedDock = ToolbarDockGeometry.dockPadding(for: .top, topFitsInline: false)
    let topStackedConfig = ToolbarDockGeometry.toolConfigPadding(
      for: .top,
      dockThickness: dockThickness,
      topFitsInline: false
    )
    XCTAssertEqual(topStackedDock.top, ToolbarDockGeometry.topBarClearance)
    XCTAssertEqual(topStackedConfig.top, ToolbarDockGeometry.topBarClearance + dockThickness + gap)

    // Bottom edge inline: primary dock at bottom 12..70, config bar starts at bottom 78.
    let bottomInlineConfig = ToolbarDockGeometry.toolConfigPadding(
      for: .bottom,
      dockThickness: dockThickness,
      bottomFitsInline: true
    )
    XCTAssertEqual(bottomInlineConfig.bottom, margin + dockThickness + gap)
    XCTAssertEqual(bottomInlineConfig.top, 0)

    // Bottom edge stacked (portrait / narrow): clears both primary dock and stacked bottom utility pills.
    let bottomStackedConfig = ToolbarDockGeometry.toolConfigPadding(
      for: .bottom,
      dockThickness: dockThickness,
      bottomFitsInline: false
    )
    XCTAssertEqual(
      bottomStackedConfig.bottom,
      margin + dockThickness + gap + ToolbarDockGeometry.bottomUtilityRowHeight + gap
    )
  }

  func testToolConfigMaxSpanHandlesNormalPortraitCompactAndShortViewports() {
    let landscape = CGSize(width: 1194, height: 834)
    let leftSpan = ToolbarDockGeometry.toolConfigMaxSpan(for: .left, in: landscape)
    XCTAssertEqual(
      leftSpan.height,
      landscape.height - ToolbarDockGeometry.topBarClearance - ToolbarDockGeometry.bottomUtilityClearance
    )
    XCTAssertEqual(leftSpan.width, landscape.width - (12 + 58 + 8) - 12)

    // Short landscape viewport (matches issue context 1389x454): side scroll fallback gets exact safe vertical span.
    let shortViewport = CGSize(width: 1389, height: 454)
    let compactDock = ToolbarDockGeometry.dockThickness(for: .left, in: shortViewport)
    let shortLeftSpan = ToolbarDockGeometry.toolConfigMaxSpan(
      for: .left,
      in: shortViewport,
      dockThickness: compactDock
    )
    XCTAssertEqual(shortLeftSpan.height, 454 - 64 - 68)
    XCTAssertEqual(shortLeftSpan.width, 1389 - (12 + 50 + 8) - 12)

    // Narrow Split View: horizontal config bar clamps cleanly inside viewport margins.
    let narrow = CGSize(width: 390, height: 844)
    let bottomSpan = ToolbarDockGeometry.toolConfigMaxSpan(
      for: .bottom,
      in: narrow,
      dockThickness: 50,
      bottomFitsInline: false
    )
    XCTAssertEqual(bottomSpan.width, 390 - 24)
    XCTAssertGreaterThanOrEqual(bottomSpan.height, 44)
  }

  func testContextualBarPaddingClearsBothPrimaryDockAndSideToolConfigBar() {
    let leftDockOnly = ToolbarDockGeometry.contextualBarPadding(for: .left, hasToolConfig: false)
    XCTAssertEqual(leftDockOnly.leading, ToolbarDockGeometry.sideDockClearance)
    XCTAssertEqual(leftDockOnly.trailing, 16)

    let leftWithInk = ToolbarDockGeometry.contextualBarPadding(
      for: .left,
      hasToolConfig: true,
      dockThickness: 58,
      configThickness: 44
    )
    XCTAssertEqual(leftWithInk.leading, 12 + 58 + 8 + 44 + 8)
    XCTAssertEqual(leftWithInk.trailing, 16)

    // Eraser vertical bar is wider (~68pt for Pixel/Stroke pills): clearance expands dynamically.
    let rightWithEraser = ToolbarDockGeometry.contextualBarPadding(
      for: .right,
      hasToolConfig: true,
      dockThickness: 58,
      configThickness: 68
    )
    XCTAssertEqual(rightWithEraser.leading, 16)
    XCTAssertEqual(rightWithEraser.trailing, 12 + 58 + 8 + 68 + 8)

    // Horizontal edges keep standard 16pt side padding regardless of ToolConfigBar.
    for edge in [ToolbarDockEdge.bottom, .top] {
      let insets = ToolbarDockGeometry.contextualBarPadding(for: edge, hasToolConfig: true)
      XCTAssertEqual(insets.leading, 16)
      XCTAssertEqual(insets.trailing, 16)
    }
  }

  func testTopSecondaryChromePaddingClearsTopDockedPrimaryAndConfigBars() {
    for edge in [ToolbarDockEdge.bottom, .left, .right] {
      XCTAssertEqual(
        ToolbarDockGeometry.topSecondaryChromePadding(for: edge, topFitsInline: false, hasToolConfig: true),
        0
      )
    }

    // Top inline without config bar needs zero extra offset.
    XCTAssertEqual(
      ToolbarDockGeometry.topSecondaryChromePadding(for: .top, topFitsInline: true, hasToolConfig: false),
      0
    )

    // Top inline WITH config bar clears the dropped config bar below the inline dock.
    let topInlineWithConfig = ToolbarDockGeometry.topSecondaryChromePadding(
      for: .top,
      topFitsInline: true,
      hasToolConfig: true,
      dockThickness: 58,
      configThickness: 44
    )
    // Primary dock reaches y = 12 + 58 = 70 (6pt past topBarClearance=64); config bar takes 44 + 8 = 52pt -> 58pt.
    XCTAssertEqual(topInlineWithConfig, 58)

    // Top stacked without config bar clears primary dock (58 + 8 = 66).
    XCTAssertEqual(
      ToolbarDockGeometry.topSecondaryChromePadding(
        for: .top,
        topFitsInline: false,
        hasToolConfig: false,
        dockThickness: 58
      ),
      66
    )

    // Top stacked WITH config bar clears primary dock + config bar (66 + 52 = 118).
    XCTAssertEqual(
      ToolbarDockGeometry.topSecondaryChromePadding(
        for: .top,
        topFitsInline: false,
        hasToolConfig: true,
        dockThickness: 58,
        configThickness: 44
      ),
      118
    )

    // Short viewport adds 6pt adjustment for tighter top bar VStack spacing.
    XCTAssertEqual(
      ToolbarDockGeometry.topSecondaryChromePadding(
        for: .top,
        topFitsInline: true,
        hasToolConfig: true,
        dockThickness: 58,
        configThickness: 44,
        isShortViewport: true
      ),
      64
    )
  }

  func testLiveSnapEdgeHysteresisAndBezelRubberBandDamping() {
    let viewport = CGSize(width: 1194, height: 834)
    XCTAssertEqual(
      ToolbarDockGeometry.liveSnapEdge(for: CGPoint(x: 40, y: 400), currentEdge: .bottom, in: viewport),
      .left
    )
    XCTAssertEqual(
      ToolbarDockGeometry.liveSnapEdge(for: CGPoint(x: 1150, y: 400), currentEdge: .left, in: viewport),
      .right
    )
    XCTAssertEqual(
      ToolbarDockGeometry.liveSnapEdge(for: CGPoint(x: 600, y: 40), currentEdge: .right, in: viewport),
      .top
    )
    XCTAssertEqual(
      ToolbarDockGeometry.liveSnapEdge(for: CGPoint(x: 600, y: 790), currentEdge: .top, in: viewport),
      .bottom
    )

    // Pulling past the outer bezel is damped to 25% of inward pull.
    let inwardLeft = ToolbarDockGeometry.rubberBandOffset(for: CGSize(width: 60, height: 0), dockedAt: .left)
    let outwardLeft = ToolbarDockGeometry.rubberBandOffset(for: CGSize(width: -60, height: 0), dockedAt: .left)
    XCTAssertGreaterThan(inwardLeft.width, 0)
    XCTAssertEqual(abs(outwardLeft.width), inwardLeft.width * 0.25, accuracy: 0.01)
  }
}
