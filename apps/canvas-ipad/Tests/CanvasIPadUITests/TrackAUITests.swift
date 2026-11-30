import XCTest

@MainActor
final class TrackAUITests: XCTestCase {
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

  func testTextAndCardEditingInsideTapAndDoubleTapCommit() {
    let app = launchApp(scene: "empty")
    let viewport = app.otherElements["canvas-viewport"]

    // 1. Card tool -> tap canvas -> verify UITextView mounts & takes focus
    let cardTool = app.buttons["copy:toolbar.tool_card"]
    XCTAssertTrue(cardTool.waitForExistence(timeout: 4))
    cardTool.tap()
    XCTAssertTrue(
      waitUntil(timeout: 4) { cardTool.isSelected },
      "Expected Card dock button to become selected before canvas tap (exists=\(cardTool.exists), hittable=\(cardTool.isHittable), selected=\(cardTool.isSelected), label='\(cardTool.label)', value='\(String(describing: cardTool.value))')\n\(app.debugDescription)"
    )

    let cardCenter = viewport.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
    cardCenter.tap()

    let editor = app.textViews["canvas-card-text-editor"]
    XCTAssertTrue(editor.waitForExistence(timeout: 4), "NativeCardTextView should mount on card tap")

    // 2. Type initial text, then tap INSIDE UITextView bounds (f4e5096 regression guard)
    editor.typeText("Hello ")
    let insideTap = editor.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    insideTap.tap()
    XCTAssertTrue(editor.exists, "Tapping inside UITextView must keep the editor open")

    editor.typeText("World")
    let typedValue = editor.value as? String ?? ""
    XCTAssertTrue(typedValue.contains("Hello World"), "Expected 'Hello World', got '\(typedValue)'")

    // 3. Tap outside to commit
    let outside = viewport.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.25))
    outside.tap()
    XCTAssertTrue(editor.waitForNonExistence(timeout: 4), "Tapping outside should commit and close editor")

    // 4. Double-tap card to re-enter edit mode & verify text persisted
    cardCenter.doubleTap()
    XCTAssertTrue(editor.waitForExistence(timeout: 4), "Double-tapping card should re-open editor")
    let reopenedValue = editor.value as? String ?? ""
    XCTAssertTrue(reopenedValue.contains("Hello World"), "Reopened editor should retain 'Hello World'")

    // 5. Commit via Escape key (or outside tap fallback if Escape didn't dismiss in simulator)
    editor.typeText(XCUIKeyboardKey.escape.rawValue)
    if !editor.waitForNonExistence(timeout: 2) {
      viewport.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.25)).tap()
    }
    XCTAssertTrue(editor.waitForNonExistence(timeout: 4), "Escape or outside tap should commit and close card editor")

    // 6. Loose Text tool smoke check
    let textTool = app.buttons["copy:toolbar.tool_text"]
    XCTAssertTrue(textTool.waitForExistence(timeout: 4))
    textTool.tap()
    XCTAssertTrue(
      waitUntil(timeout: 4) { textTool.isSelected },
      "Expected Text dock button to become selected before canvas tap (exists=\(textTool.exists), hittable=\(textTool.isHittable), selected=\(textTool.isSelected), label='\(textTool.label)', value='\(String(describing: textTool.value))')\n\(app.debugDescription)"
    )
    viewport.coordinate(withNormalizedOffset: CGVector(dx: 0.35, dy: 0.65)).tap()
    XCTAssertTrue(editor.waitForExistence(timeout: 4), "Loose text editor should mount")
    editor.typeText("Loose Note")
    outside.tap()
    XCTAssertTrue(editor.waitForNonExistence(timeout: 4), "Outside tap should commit loose text")
  }

  func testZeroRestingSwiftUIOverlays() {
    let app = launchApp(scene: "default")

    XCTAssertFalse(app.textViews["canvas-card-text-editor"].exists)
    XCTAssertFalse(app.textFields["section-title-editor"].exists)
    XCTAssertFalse(app.textFields["connector-label-editor"].exists)

    // Any resting StaticText bearing card/section copy must be a CanvasMTKView VoiceOver semantic element
    // (`semantic-*`), never a resting SwiftUI overlay Text view.
    let nonSemanticCardTexts = app.descendants(matching: .staticText).matching(
      NSPredicate(
        format: "(label CONTAINS 'Spatial Notes' OR label CONTAINS 'Workspace Notes') AND NOT (identifier BEGINSWITH 'semantic-')"
      )
    )
    XCTAssertEqual(
      nonSemanticCardTexts.count,
      0,
      "Expected zero resting SwiftUI overlay StaticText elements for cards/sections"
    )
  }

  func testSelectionBarControlsAndCommandPalette() {
    let app = launchApp(scene: "selection")

    let monoFont = app.buttons["selection-font-mono"]
    XCTAssertTrue(monoFont.waitForExistence(timeout: 4))
    monoFont.tap()
    XCTAssertTrue(monoFont.isSelected)

    let sizePlus = app.buttons["selection-font-size-plus"]
    XCTAssertTrue(sizePlus.exists)
    sizePlus.tap()

    XCTAssertTrue(app.buttons["selection-duplicate"].exists)
    XCTAssertTrue(app.buttons["selection-delete"].exists)

    let paletteBtn = app.buttons["topbar-palette"]
    XCTAssertTrue(paletteBtn.exists)
    paletteBtn.tap()

    let searchInput = app.textFields["palette-search-input"]
    XCTAssertTrue(searchInput.waitForExistence(timeout: 4))
    searchInput.tap()
    searchInput.typeText("Lock")

    let toggleLockAction = app.buttons["palette-action-arrange.toggle_lock"]
    XCTAssertTrue(toggleLockAction.waitForExistence(timeout: 4))

    let closePalette = app.buttons["palette-close"]
    XCTAssertTrue(closePalette.exists)
    closePalette.tap()
    XCTAssertTrue(searchInput.waitForNonExistence(timeout: 4))
  }

  func testMediaLockToggleViaSelectionBar() {
    let app = launchApp(scene: "media-lock")

    let lockBtn = app.buttons["selection-toggle-lock"]
    XCTAssertTrue(lockBtn.waitForExistence(timeout: 4), "Expected selection-toggle-lock for selected Media")
    XCTAssertEqual(lockBtn.label, "Lock")

    lockBtn.tap()
    XCTAssertTrue(
      waitUntil(timeout: 4) { lockBtn.label == "Unlock" },
      "Expected selection-toggle-lock label to update to Unlock (exists=\(lockBtn.exists), hittable=\(lockBtn.isHittable), selected=\(lockBtn.isSelected), label='\(lockBtn.label)', value='\(String(describing: lockBtn.value))')\n\(app.debugDescription)"
    )

    lockBtn.tap()
    XCTAssertTrue(
      waitUntil(timeout: 4) { lockBtn.label == "Lock" },
      "Expected selection-toggle-lock label to update to Lock (exists=\(lockBtn.exists), hittable=\(lockBtn.isHittable), selected=\(lockBtn.isSelected), label='\(lockBtn.label)', value='\(String(describing: lockBtn.value))')\n\(app.debugDescription)"
    )
  }
}
