import CoreGraphics
import SwiftUI
import UIKit
import XCTest
@testable import CanvasIPad

final class ContextIconTests: XCTestCase {
  func testAllCanonicalIconsHaveDefinitionsAndValidPaths() {
    XCTAssertGreaterThan(ContextIconName.allCases.count, 100)
    for icon in ContextIconName.allCases {
      let def = ContextIconRegistry.definition(for: icon)
      XCTAssertGreaterThanOrEqual(def.gain, 1.0, "Icon \(icon.rawValue) gain < 1")
      XCTAssertLessThanOrEqual(def.gain, 1.5, "Icon \(icon.rawValue) gain > 1.5")

      let elementCount = def.strokes.count + def.dots.count + def.ribbons.count
      XCTAssertGreaterThan(elementCount, 0, "Icon \(icon.rawValue) has no geometry")

      for stroke in def.strokes {
        let path = SVGPathParser.path(for: stroke.d)
        XCTAssertFalse(path.isEmpty, "Icon \(icon.rawValue) stroke path empty: \(stroke.d)")
        let box = path.boundingBoxOfPath
        XCTAssertTrue(box.minX >= -32 && box.maxX <= 288, "Icon \(icon.rawValue) X out of viewBox: \(box)")
        XCTAssertTrue(box.minY >= -32 && box.maxY <= 288, "Icon \(icon.rawValue) Y out of viewBox: \(box)")
      }
      for ribbon in def.ribbons {
        let path = SVGPathParser.path(for: ribbon.d)
        XCTAssertFalse(path.isEmpty, "Icon \(icon.rawValue) ribbon path empty: \(ribbon.d)")
      }
    }
  }

  func testTemplateMaskRendersVisibleAlphaPixels() {
    let samples: [ContextIconName] = [.search, .layers, .undo, .redo, .lock, .cpu, .alignCenterH, .backspace]
    for icon in samples {
      let image = ContextIconRenderer.templateUIImage(icon, size: 24, displayScale: 2)
      XCTAssertEqual(image.renderingMode, .alwaysTemplate)
      guard let cgImage = image.cgImage else {
        XCTFail("Expected CGImage for \(icon.rawValue)")
        continue
      }
      XCTAssertEqual(cgImage.width, 48)
      XCTAssertEqual(cgImage.height, 48)
      XCTAssertGreaterThan(nonZeroAlphaCount(cgImage), 40, "Icon \(icon.rawValue) rendered blank")
    }
  }

  @MainActor
  func testContextIconSwiftUIRendersAndGainLiftsMutedContrast() {
    let renderer = ImageRenderer(content: ContextIcon(.search, size: 24).foregroundStyle(Color.black))
    renderer.scale = 2
    let visible = renderer.cgImage.map(nonZeroAlphaCount) ?? 0
    XCTAssertGreaterThan(visible, 100, "ContextIcon SwiftUI view must render visible pixels")

    let muted = UIColor(white: 0.45, alpha: 0.65)
    let boostedLight = ContextIconGain.apply(to: muted, gain: 1.45, isDark: false)
    var a: CGFloat = 0
    XCTAssertTrue(boostedLight.getWhite(nil, alpha: &a))
    XCTAssertGreaterThan(a, 0.9, "OKLCH gain should lift muted alpha proportionally")
  }

  private func nonZeroAlphaCount(_ cgImage: CGImage) -> Int {
    let w = cgImage.width
    let h = cgImage.height
    var bytes = [UInt8](repeating: 0, count: w * h * 4)
    let space = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
      data: &bytes,
      width: w,
      height: h,
      bitsPerComponent: 8,
      bytesPerRow: w * 4,
      space: space,
      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else {
      return 0
    }
    ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))
    var count = 0
    for i in stride(from: 3, to: bytes.count, by: 4) where bytes[i] > 10 {
      count += 1
    }
    return count
  }
}
