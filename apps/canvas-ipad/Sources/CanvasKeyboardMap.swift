import UIKit

/// Complete HID-to-DOM `KeyboardEvent.code` and logical key mapping for hardware keyboards on iPadOS,
/// matching the Rust `canvas_engine::keymap` physical codes across A–Z, 0–9, punctuation, and navigation keys.
enum CanvasKeyboardMap {
  static func logicalKey(for key: UIKey, fallbackCode: String) -> String {
    switch key.keyCode {
    case .keyboardReturnOrEnter, .keypadEnter: return "Enter"
    case .keyboardEscape: return "Escape"
    case .keyboardTab: return "Tab"
    case .keyboardDeleteOrBackspace: return "Backspace"
    case .keyboardDeleteForward: return "Delete"
    case .keyboardLeftArrow: return "ArrowLeft"
    case .keyboardRightArrow: return "ArrowRight"
    case .keyboardUpArrow: return "ArrowUp"
    case .keyboardDownArrow: return "ArrowDown"
    case .keyboardSpacebar: return " "
    default:
      return key.charactersIgnoringModifiers.isEmpty ? fallbackCode : key.charactersIgnoringModifiers
    }
  }

  static func physicalCode(for key: UIKey) -> String {
    physicalCode(forUsage: key.keyCode) ?? key.charactersIgnoringModifiers
  }

  static func physicalCode(forUsage usage: UIKeyboardHIDUsage) -> String? {
    if let letter = letterCode(forUsage: usage) { return letter }
    if let digit = digitCode(forUsage: usage) { return digit }
    return punctuationOrControlCode(forUsage: usage)
  }

  private static func letterCode(forUsage usage: UIKeyboardHIDUsage) -> String? {
    switch usage {
    case .keyboardA: return "KeyA"
    case .keyboardB: return "KeyB"
    case .keyboardC: return "KeyC"
    case .keyboardD: return "KeyD"
    case .keyboardE: return "KeyE"
    case .keyboardF: return "KeyF"
    case .keyboardG: return "KeyG"
    case .keyboardH: return "KeyH"
    case .keyboardI: return "KeyI"
    case .keyboardJ: return "KeyJ"
    case .keyboardK: return "KeyK"
    case .keyboardL: return "KeyL"
    case .keyboardM: return "KeyM"
    case .keyboardN: return "KeyN"
    case .keyboardO: return "KeyO"
    case .keyboardP: return "KeyP"
    case .keyboardQ: return "KeyQ"
    case .keyboardR: return "KeyR"
    case .keyboardS: return "KeyS"
    case .keyboardT: return "KeyT"
    case .keyboardU: return "KeyU"
    case .keyboardV: return "KeyV"
    case .keyboardW: return "KeyW"
    case .keyboardX: return "KeyX"
    case .keyboardY: return "KeyY"
    case .keyboardZ: return "KeyZ"
    default: return nil
    }
  }

  private static func digitCode(forUsage usage: UIKeyboardHIDUsage) -> String? {
    switch usage {
    case .keyboard0, .keypad0: return "Digit0"
    case .keyboard1, .keypad1: return "Digit1"
    case .keyboard2, .keypad2: return "Digit2"
    case .keyboard3, .keypad3: return "Digit3"
    case .keyboard4, .keypad4: return "Digit4"
    case .keyboard5, .keypad5: return "Digit5"
    case .keyboard6, .keypad6: return "Digit6"
    case .keyboard7, .keypad7: return "Digit7"
    case .keyboard8, .keypad8: return "Digit8"
    case .keyboard9, .keypad9: return "Digit9"
    default: return nil
    }
  }

  private static func punctuationOrControlCode(forUsage usage: UIKeyboardHIDUsage) -> String? {
    switch usage {
    case .keyboardSpacebar: return "Space"
    case .keyboardTab: return "Tab"
    case .keyboardHyphen, .keypadHyphen: return "Minus"
    case .keyboardEqualSign, .keypadEqualSign, .keypadPlus: return "Equal"
    case .keyboardOpenBracket: return "BracketLeft"
    case .keyboardCloseBracket: return "BracketRight"
    case .keyboardBackslash, .keyboardNonUSPound: return "Backslash"
    case .keyboardSemicolon: return "Semicolon"
    case .keyboardQuote: return "Quote"
    case .keyboardGraveAccentAndTilde: return "Backquote"
    case .keyboardComma: return "Comma"
    case .keyboardPeriod, .keypadPeriod: return "Period"
    case .keyboardSlash, .keypadSlash: return "Slash"
    case .keyboardDeleteOrBackspace: return "Backspace"
    case .keyboardDeleteForward: return "Delete"
    case .keyboardEscape: return "Escape"
    case .keyboardReturnOrEnter, .keypadEnter: return "Enter"
    case .keyboardLeftArrow: return "ArrowLeft"
    case .keyboardRightArrow: return "ArrowRight"
    case .keyboardUpArrow: return "ArrowUp"
    case .keyboardDownArrow: return "ArrowDown"
    default: return nil
    }
  }
}
