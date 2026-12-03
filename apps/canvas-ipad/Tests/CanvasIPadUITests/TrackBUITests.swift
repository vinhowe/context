import XCTest

@MainActor
final class TrackBUITests: XCTestCase {
  override func setUpWithError() throws {
    continueAfterFailure = false
  }

  private func launchApp(scene: String) -> XCUIApplication {
    let app = XCUIApplication()
    app.launchArguments = ["-shot-offline", "-shot-scene", scene]
    app.launch()
    let viewport = app.otherElements["canvas-viewport"]
    XCTAssertTrue(viewport.waitForExistence(timeout: 8), "Expected canvas-viewport to exist")
    return app
  }

  @discardableResult
  private func waitUntil(
    timeout: TimeInterval = 4,
    condition: () -> Bool
  ) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
      if condition() {
        return true
      }
      RunLoop.current.run(until: Date().addingTimeInterval(0.05))
    }
    return condition()
  }

  func testMediaPdfSceneChromeAndInkOverLockedPdf() {
    let app = launchApp(scene: "media-pdf")
    let viewport = app.otherElements["canvas-viewport"]

    // Zero resting SwiftUI editors/overlays.
    XCTAssertFalse(app.textViews["canvas-card-text-editor"].exists)
    XCTAssertFalse(app.textFields["section-title-editor"].exists)
    XCTAssertFalse(app.textFields["connector-label-editor"].exists)

    let nonSemanticMediaTexts = app.descendants(matching: .staticText).matching(
      NSPredicate(
        format: "(label CONTAINS 'Media & PDF' OR label CONTAINS 'Metrics Snapshot') AND NOT (identifier BEGINSWITH 'semantic-')"
      )
    )
    XCTAssertEqual(
      nonSemanticMediaTexts.count,
      0,
      "Expected zero resting SwiftUI overlay StaticText elements for media/widget/section"
    )

    let inkTool = app.buttons["copy:toolbar.tool_ink"]
    XCTAssertTrue(inkTool.waitForExistence(timeout: 4))
    inkTool.tap()
    XCTAssertTrue(
      waitUntil(timeout: 4) { inkTool.isSelected },
      "Expected Ink dock button to become selected"
    )

    // Drag across the locked PDF centered in the viewport.
    let startPt = viewport.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: 0.44))
    let endPt = viewport.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.52))
    startPt.press(forDuration: 0.05, thenDragTo: endPt)

    let selectTool = app.buttons["copy:toolbar.tool_select"]
    XCTAssertTrue(selectTool.waitForExistence(timeout: 4))
    selectTool.tap()
    XCTAssertTrue(
      waitUntil(timeout: 4) { selectTool.isSelected },
      "Expected Select dock button to become selected"
    )

    let undoBtn = app.buttons["topbar-undo"]
    XCTAssertTrue(undoBtn.waitForExistence(timeout: 4))
    XCTAssertTrue(
      waitUntil(timeout: 4) { undoBtn.isEnabled },
      "Expected topbar-undo to be enabled after drawing ink over locked PDF"
    )

    // Undo the new ink stroke and verify redo becomes enabled while scene stays intact.
    undoBtn.tap()
    let redoBtn = app.buttons["topbar-redo"]
    XCTAssertTrue(
      waitUntil(timeout: 4) { redoBtn.isEnabled },
      "Expected topbar-redo to become enabled after undoing ink over locked PDF"
    )
  }

  func testMediaImportMenuAndSelectionBarLockActions() {
    let app = launchApp(scene: "media-lock")
    let viewport = app.otherElements["canvas-viewport"]

    let importMenu = app.buttons["copy:toolbar.tool_media"]
    XCTAssertTrue(importMenu.waitForExistence(timeout: 4), "Expected Media Island Pod button in bottom dock")
    importMenu.tap()

    let photosBtn = app.buttons["media-import-photos"]
    let filesBtn = app.buttons["media-import-files"]
    XCTAssertTrue(photosBtn.waitForExistence(timeout: 4), "Expected media-import-photos menu item")
    XCTAssertTrue(filesBtn.waitForExistence(timeout: 4), "Expected media-import-files menu item")

    // Dismiss the menu popover cleanly without altering the selected media node.
    viewport.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.22)).tap()
    XCTAssertTrue(photosBtn.waitForNonExistence(timeout: 4), "Menu should dismiss cleanly")

    let lockBtn = app.buttons["selection-toggle-lock"]
    let deleteBtn = app.buttons["selection-delete"]
    XCTAssertTrue(lockBtn.waitForExistence(timeout: 4), "Expected selection-toggle-lock for selected Media")
    XCTAssertTrue(deleteBtn.exists, "Expected selection-delete in SelectionBarView")
    XCTAssertEqual(lockBtn.label, "Lock")
    XCTAssertTrue(deleteBtn.isEnabled, "Expected selection-delete enabled when media is unlocked")

    lockBtn.tap()
    XCTAssertTrue(
      waitUntil(timeout: 4) { lockBtn.label == "Unlock" && !deleteBtn.isEnabled },
      "Expected selection-toggle-lock to lock ('Unlock') and disable selection-delete"
    )

    lockBtn.tap()
    XCTAssertTrue(
      waitUntil(timeout: 4) { lockBtn.label == "Lock" && deleteBtn.isEnabled },
      "Expected selection-toggle-lock to unlock ('Lock') and re-enable selection-delete"
    )
  }
}
