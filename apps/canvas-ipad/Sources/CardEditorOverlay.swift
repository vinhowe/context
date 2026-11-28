import SwiftUI
import UIKit

/// Mirror of Rust `canvas_engine::EditSessionView` for native `UITextView` Focus-Swap.
struct CanvasEditSession: Codable, Equatable, Sendable {
  let node_id: String
  let screen_x: Double
  let screen_y: Double
  let screen_width: Double
  let screen_height: Double
  let rotation_rad: Double
  let use_upright_lens: Bool
  let zoom: Double
  let text: String
  let caret_utf16: Int
  let style: CanvasCardStyle
}

struct CanvasLayoutRun: Codable, Equatable, Sendable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
  let font_size: Double
  let bold: Bool
  let italic: Bool
  let kind: String
  let text: String
}

struct CanvasLayoutRule: Codable, Equatable, Sendable {
  let x: Double
  let y: Double
  let width: Double
  let thickness: Double
}

struct CanvasLayoutPillRect: Codable, Equatable, Sendable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

struct CanvasLayoutPill: Codable, Equatable, Sendable {
  let rect: CanvasLayoutPillRect
  let is_error: Bool
}

struct CanvasCardLayout: Codable, Equatable, Sendable {
  let size_width: Double
  let size_height: Double
  let runs: [CanvasLayoutRun]
  let rules: [CanvasLayoutRule]
  let pills: [CanvasLayoutPill]
  let spoken_text: String
}

struct CanvasRenderedCard: Codable, Identifiable, Equatable, Sendable {
  let node_id: String
  let screen_x: Double
  let screen_y: Double
  let screen_width: Double
  let screen_height: Double
  let rotation_rad: Double
  let zoom: Double
  let is_editing: Bool
  let style: CanvasCardStyle
  let layout: CanvasCardLayout

  var id: String { node_id }
}

/// Native `UITextView` subclass adding Figma-style hardware keyboard exit (`Escape`, `⌘Return`, `Ctrl+Return`)
/// while preserving Apple Pencil Scribble, iPadOS loupe, IME composition, and system spellcheck.
final class CanvasCardTextView: UITextView {
  var onFinishEditing: (() -> Void)?

  override var keyCommands: [UIKeyCommand]? {
    let base = super.keyCommands ?? []
    let esc = UIKeyCommand(
      title: "Finish Editing",
      action: #selector(handleFinishEditingCommand),
      input: UIKeyCommand.inputEscape,
      modifierFlags: []
    )
    esc.wantsPriorityOverSystemBehavior = true

    let cmdReturn = UIKeyCommand(
      title: "Commit Text",
      action: #selector(handleFinishEditingCommand),
      input: "\r",
      modifierFlags: .command
    )
    cmdReturn.wantsPriorityOverSystemBehavior = true

    let ctrlReturn = UIKeyCommand(
      title: "Commit Text",
      action: #selector(handleFinishEditingCommand),
      input: "\r",
      modifierFlags: .control
    )
    ctrlReturn.wantsPriorityOverSystemBehavior = true

    return base + [esc, cmdReturn, ctrlReturn]
  }

  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    for press in presses {
      guard let key = press.key else { continue }
      let mods = key.modifierFlags.intersection([.command, .control, .alternate, .shift])
      let isBareEscape = key.keyCode == .keyboardEscape && mods.isEmpty
      let isReturn = key.keyCode == .keyboardReturnOrEnter || key.keyCode == .keypadEnter
      let isCommitReturn = isReturn && (mods.contains(.command) || mods.contains(.control))
      if isBareEscape || isCommitReturn {
        handleFinishEditingCommand()
        return
      }
    }
    super.pressesBegan(presses, with: event)
  }

  @objc private func handleFinishEditingCommand() {
    onFinishEditing?()
  }
}

/// Native `UITextView` Focus-Swap editor giving Apple Pencil Scribble, iPadOS loupe,
/// system spellcheck/dictation, Figma keyboard exits (`Esc` / `⌘↩`), and `Loro` UTF-16 splice syncing.
struct NativeCardTextView: UIViewRepresentable {
  let session: CanvasEditSession
  let onSplice: (String, Int, Int, String, Int) -> Void
  let onClose: () -> Void

  func makeCoordinator() -> Coordinator {
    Coordinator(parent: self)
  }

  private func applyStyle(to tv: UITextView, style: CanvasCardStyle, zoom: Double) {
    let base = style.base_font_size > 0 ? style.base_font_size : 14.0
    let fontSize = CGFloat(max(11.0, min(72.0, base * zoom)))
    tv.font = CanvasFonts.uiFont(voice: style.font, size: fontSize)
    tv.textAlignment = switch style.align {
    case "center": .center
    case "right": .right
    default: .left
    }
    let z = CGFloat(max(zoom, 0.2))
    if style.chrome == "loose" {
      tv.textContainerInset = UIEdgeInsets(top: 4 * z, left: 6 * z, bottom: 4 * z, right: 6 * z)
    } else {
      tv.textContainerInset = UIEdgeInsets(top: 14 * z, left: 12 * z, bottom: 14 * z, right: 12 * z)
    }
  }

  func makeUIView(context: Context) -> CanvasCardTextView {
    let tv = CanvasCardTextView()
    tv.delegate = context.coordinator
    tv.backgroundColor = .clear
    tv.textContainer.lineFragmentPadding = 0
    applyStyle(to: tv, style: session.style, zoom: session.zoom)
    tv.text = session.text
    let caret = min(session.caret_utf16, (session.text as NSString).length)
    tv.selectedRange = NSRange(location: caret, length: 0)
    context.coordinator.lastSyncedText = session.text
    context.coordinator.nodeId = session.node_id
    tv.onFinishEditing = { [weak tv, weak coordinator = context.coordinator] in
      guard let tv, let coordinator else { return }
      coordinator.finishEditing(tv)
    }
    DispatchQueue.main.async { tv.becomeFirstResponder() }
    return tv
  }

  func updateUIView(_ tv: CanvasCardTextView, context: Context) {
    context.coordinator.parent = self
    tv.onFinishEditing = { [weak tv, weak coordinator = context.coordinator] in
      guard let tv, let coordinator else { return }
      coordinator.finishEditing(tv)
    }
    applyStyle(to: tv, style: session.style, zoom: session.zoom)
    if context.coordinator.nodeId != session.node_id {
      context.coordinator.nodeId = session.node_id
      context.coordinator.isClosing = false
      context.coordinator.lastSyncedText = session.text
      tv.text = session.text
      let caret = min(session.caret_utf16, (session.text as NSString).length)
      tv.selectedRange = NSRange(location: caret, length: 0)
      return
    }
    if tv.markedTextRange == nil && context.coordinator.lastSyncedText != session.text {
      context.coordinator.lastSyncedText = session.text
      tv.text = session.text
      let caret = min(session.caret_utf16, (session.text as NSString).length)
      tv.selectedRange = NSRange(location: caret, length: 0)
    }
  }

  @MainActor
  final class Coordinator: NSObject, UITextViewDelegate {
    var parent: NativeCardTextView
    var lastSyncedText = ""
    var nodeId = ""
    var isClosing = false

    init(parent: NativeCardTextView) {
      self.parent = parent
    }

    func syncTextIfNeeded(_ textView: UITextView, force: Bool) {
      if !force && textView.markedTextRange != nil { return }
      let next = textView.text ?? ""
      guard next != lastSyncedText else { return }
      let prevNs = lastSyncedText as NSString
      let nextNs = next as NSString
      var start = 0
      let minLen = min(prevNs.length, nextNs.length)
      while start < minLen && prevNs.character(at: start) == nextNs.character(at: start) {
        start += 1
      }
      var prevEnd = prevNs.length
      var nextEnd = nextNs.length
      while prevEnd > start && nextEnd > start
        && prevNs.character(at: prevEnd - 1) == nextNs.character(at: nextEnd - 1)
      {
        prevEnd -= 1
        nextEnd -= 1
      }
      let inserted = nextNs.substring(with: NSRange(location: start, length: nextEnd - start))
      lastSyncedText = next
      let caret = textView.selectedRange.location
      parent.onSplice(nodeId, start, prevEnd - start, inserted, caret)
    }

    func finishEditing(_ textView: UITextView) {
      guard !isClosing else { return }
      isClosing = true
      textView.unmarkText()
      syncTextIfNeeded(textView, force: true)
      textView.resignFirstResponder()
      parent.onClose()
    }

    func textViewDidChange(_ textView: UITextView) {
      syncTextIfNeeded(textView, force: false)
    }

    func textViewDidEndEditing(_ textView: UITextView) {
      guard !isClosing else { return }
      isClosing = true
      syncTextIfNeeded(textView, force: true)
      parent.onClose()
    }
  }
}

/// Renders Rust's deterministic portable Markdown + LaTeX layout at rest (zero UIKit layout backflow).
struct CardLayoutOverlay: View {
  let cards: [CanvasRenderedCard]

  var body: some View {
    ZStack(alignment: .topLeading) {
      ForEach(cards) { card in
        if !card.is_editing {
          let z = max(card.zoom, 0.01)
          let isLoose = card.style.chrome == "loose"
          let cardW = max(card.screen_width, card.layout.size_width * z)
          let cardH = max(card.screen_height, card.layout.size_height * z)
          let cornerR = isLoose ? 0.0 : 12.0 * z
          ZStack(alignment: .topLeading) {
            if !isLoose {
              RoundedRectangle(cornerRadius: cornerR, style: .continuous)
                .fill(Color(uiColor: .secondarySystemBackground))
                .overlay(
                  RoundedRectangle(cornerRadius: cornerR, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.16), lineWidth: 1)
                )
                .shadow(color: .black.opacity(0.08), radius: 4 * z, y: 1 * z)
            }

            ForEach(Array(card.layout.pills.enumerated()), id: \.offset) { _, pill in
              RoundedRectangle(cornerRadius: 4 * z, style: .continuous)
                .fill(pill.is_error ? Color.red.opacity(0.12) : Color.primary.opacity(0.08))
                .frame(width: pill.rect.width * z, height: pill.rect.height * z)
                .offset(x: pill.rect.x * z, y: pill.rect.y * z)
            }

            ForEach(Array(card.layout.rules.enumerated()), id: \.offset) { _, rule in
              Rectangle()
                .fill(Color.primary.opacity(0.8))
                .frame(width: rule.width * z, height: max(1.0, rule.thickness * z))
                .offset(x: rule.x * z, y: rule.y * z)
            }

            ForEach(Array(card.layout.runs.enumerated()), id: \.offset) { _, run in
              Text(run.text)
                .font(runFont(run, voice: card.style.font, zoom: z))
                .foregroundStyle(run.kind == "math_fallback" ? Color.red : Color.primary)
                .fixedSize()
                .offset(x: run.x * z, y: run.y * z)
            }
          }
          .frame(width: cardW, height: cardH, alignment: .topLeading)
          .rotationEffect(.radians(card.rotation_rad), anchor: .center)
          .offset(x: card.screen_x, y: card.screen_y)
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(card.layout.spoken_text)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .ignoresSafeArea()
    .allowsHitTesting(false)
  }

  private func runFont(_ run: CanvasLayoutRun, voice: String, zoom: Double) -> Font {
    let resolvedVoice: String = switch run.kind {
    case "code", "math_fallback": "mono"
    case "heading": voice == "serif" ? "sans" : voice
    default: voice
    }
    return CanvasFonts.swiftUIFont(
      voice: resolvedVoice,
      size: CGFloat(max(1.0, run.font_size * zoom)),
      bold: run.bold,
      italic: run.italic
    )
  }
}
