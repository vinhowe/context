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
  let layout: CanvasCardLayout

  var id: String { node_id }
}

/// Native `UITextView` Focus-Swap editor giving Apple Pencil Scribble, iPadOS loupe,
/// system spellcheck/dictation, and `Loro` UTF-16 splice syncing with preserved caret.
struct NativeCardTextView: UIViewRepresentable {
  let session: CanvasEditSession
  let onSplice: (String, Int, Int, String, Int) -> Void
  let onClose: () -> Void

  func makeCoordinator() -> Coordinator {
    Coordinator(parent: self)
  }

  func makeUIView(context: Context) -> UITextView {
    let tv = UITextView()
    tv.delegate = context.coordinator
    tv.backgroundColor = .clear
    tv.textContainerInset = UIEdgeInsets(top: 14, left: 12, bottom: 14, right: 12)
    tv.font = .preferredFont(forTextStyle: .body)
    tv.adjustsFontForContentSizeCategory = true
    tv.text = session.text
    let caret = min(session.caret_utf16, (session.text as NSString).length)
    tv.selectedRange = NSRange(location: caret, length: 0)
    context.coordinator.lastSyncedText = session.text
    context.coordinator.nodeId = session.node_id
    DispatchQueue.main.async { tv.becomeFirstResponder() }
    return tv
  }

  func updateUIView(_ tv: UITextView, context: Context) {
    context.coordinator.parent = self
    let fontSize = max(12.0, min(28.0, 14.0 * session.zoom))
    tv.font = .systemFont(ofSize: fontSize)
    if context.coordinator.nodeId != session.node_id {
      context.coordinator.nodeId = session.node_id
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

  final class Coordinator: NSObject, UITextViewDelegate {
    var parent: NativeCardTextView
    var lastSyncedText = ""
    var nodeId = ""

    init(parent: NativeCardTextView) {
      self.parent = parent
    }

    func textViewDidChange(_ textView: UITextView) {
      guard textView.markedTextRange == nil else { return }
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

    func textViewDidEndEditing(_ textView: UITextView) {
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
          let cardW = card.layout.size_width * z
          let cardH = max(card.screen_height, card.layout.size_height * z)
          let cornerR = 12.0 * z
          ZStack(alignment: .topLeading) {
            RoundedRectangle(cornerRadius: cornerR, style: .continuous)
              .fill(Color(uiColor: .secondarySystemBackground))
              .overlay(
                RoundedRectangle(cornerRadius: cornerR, style: .continuous)
                  .strokeBorder(Color.primary.opacity(0.16), lineWidth: 1)
              )
              .shadow(color: .black.opacity(0.08), radius: 4 * z, y: 1 * z)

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
                .font(runFont(run, zoom: z))
                .foregroundStyle(run.kind == "math_fallback" ? Color.red : Color.primary)
                .fixedSize()
                .offset(x: run.x * z, y: run.y * z)
            }
          }
          .frame(width: cardW, height: cardH, alignment: .topLeading)
          .rotationEffect(.radians(card.rotation_rad), anchor: .topLeading)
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

  private func runFont(_ run: CanvasLayoutRun, zoom: Double) -> Font {
    let weight: Font.Weight = run.bold ? .semibold : .regular
    let design: Font.Design =
      (run.kind == "code" || run.kind == "math_fallback")
      ? .monospaced
      : (run.kind == "heading" ? .default : .serif)
    let base = Font.system(size: max(1.0, run.font_size * zoom), weight: weight, design: design)
    return run.italic ? base.italic() : base
  }
}
