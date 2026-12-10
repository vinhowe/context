import SwiftUI
import UIKit

/// Pure viewport-follow pan calculation keeping an active caret rect inside safe screen margins.
enum CanvasViewportFollow: Sendable {
  struct Margins: Sendable, Equatable {
    let left: Double
    let right: Double
    let top: Double
    let bottom: Double

    static let `default` = Margins(left: 48, right: 48, top: 64, bottom: 96)
  }

  private static func panAxisDelta(
    minTarget: Double,
    maxTarget: Double,
    safeMin: Double,
    safeMax: Double
  ) -> Double {
    let below = minTarget < safeMin
    let above = maxTarget > safeMax
    let delta: Double
    if below && above {
      delta = (safeMin + safeMax) * 0.5 - (minTarget + maxTarget) * 0.5
    } else if above {
      delta = safeMax - maxTarget
    } else if below {
      delta = safeMin - minTarget
    } else {
      delta = 0
    }
    return abs(delta) < 0.5 ? 0 : delta
  }

  /// Compute screen-point `(dx, dy)` camera pan keeping `target` inside `viewport` with `margins`.
  static func panDelta(
    target: CGRect,
    viewport: CGRect,
    margins: Margins = .default
  ) -> CGVector {
    guard target.origin.x.isFinite, target.origin.y.isFinite,
      target.size.width.isFinite, target.size.height.isFinite,
      viewport.origin.x.isFinite, viewport.origin.y.isFinite,
      viewport.size.width > 0, viewport.size.height > 0
    else { return .zero }
    let padL = min(max(0, margins.left), Double(viewport.width) * 0.25)
    let padR = min(max(0, margins.right), Double(viewport.width) * 0.25)
    let padT = min(max(0, margins.top), Double(viewport.height) * 0.25)
    let padB = min(max(0, margins.bottom), Double(viewport.height) * 0.25)
    let dx = panAxisDelta(
      minTarget: Double(target.minX),
      maxTarget: Double(target.maxX),
      safeMin: Double(viewport.minX) + padL,
      safeMax: Double(viewport.maxX) - padR
    )
    let dy = panAxisDelta(
      minTarget: Double(target.minY),
      maxTarget: Double(target.maxY),
      safeMin: Double(viewport.minY) + padT,
      safeMax: Double(viewport.maxY) - padB
    )
    return CGVector(dx: dx, dy: dy)
  }
}

/// Native `UITextView` subclass adding Figma-style hardware keyboard exit (`Escape`, `⌘Return`, `Ctrl+Return`)
/// while preserving Apple Pencil Scribble, iPadOS loupe, IME composition, and system spellcheck.
final class CanvasCardTextView: UITextView {
  var onFinishEditing: (() -> Void)?
  var shouldAutoFocus = false
  var verticalAlign: String = "top"
  var baseInsets: UIEdgeInsets = .zero

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window != nil && shouldAutoFocus && !isFirstResponder {
      DispatchQueue.main.async { [weak self] in
        guard let self, self.window != nil, self.shouldAutoFocus, !self.isFirstResponder else {
          return
        }
        self.shouldAutoFocus = false
        self.becomeFirstResponder()
      }
    }
  }

  func applyVerticalAlignmentInsets() {
    guard verticalAlign == "middle" || verticalAlign == "bottom", bounds.height > 1 else {
      if textContainerInset != baseInsets { textContainerInset = baseInsets }
      return
    }
    let availW = max(16, bounds.width - baseInsets.left - baseInsets.right)
    let measured = sizeThatFits(CGSize(width: availW, height: .greatestFiniteMagnitude))
    let textH = max(0, measured.height - textContainerInset.top - textContainerInset.bottom)
    let top: CGFloat =
      verticalAlign == "middle"
      ? max(0, (bounds.height - textH) * 0.5)
      : max(0, bounds.height - textH - baseInsets.bottom)
    let next = UIEdgeInsets(top: top, left: baseInsets.left, bottom: 0, right: baseInsets.right)
    if textContainerInset != next { textContainerInset = next }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    applyVerticalAlignmentInsets()
    if !isScrollEnabled && contentOffset != .zero {
      contentOffset = .zero
    }
  }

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
  let viewportSize: CGSize
  let onSplice: (String, Int, Int, String, Int) -> Void
  let onPan: (Double, Double) -> Void
  let onClose: () -> Void

  func makeCoordinator() -> Coordinator {
    Coordinator(parent: self)
  }

  func sizeThatFits(
    _ proposal: ProposedViewSize,
    uiView: CanvasCardTextView,
    context: Context
  ) -> CGSize? {
    CGSize(width: proposal.width ?? 0, height: proposal.height ?? 0)
  }

  private func configureGeometry(for tv: CanvasCardTextView, style: CanvasCardStyle, insets: UIEdgeInsets) {
    let isFixed = style.sizing == "fixed"
    if tv.isScrollEnabled != isFixed {
      tv.isScrollEnabled = isFixed
    }
    if !isFixed && tv.contentOffset != .zero {
      tv.contentOffset = .zero
    }
    tv.clipsToBounds = isFixed
    tv.verticalAlign = style.chrome == "loose" ? "top" : style.vertical_align
    tv.baseInsets = insets
    tv.applyVerticalAlignmentInsets()
  }

  private func setContent(
    on tv: CanvasCardTextView,
    text: String,
    caretUtf16: Int,
    layout: CanvasCardMetrics.EditorLayout
  ) {
    let attrs = CanvasCardMetrics.typingAttributes(for: layout)
    if text.isEmpty {
      tv.text = ""
      tv.font = layout.font
      tv.textColor = .label
      tv.textAlignment = layout.alignment
    } else {
      tv.attributedText = NSAttributedString(string: text, attributes: attrs)
    }
    let caret = min(caretUtf16, (text as NSString).length)
    tv.selectedRange = NSRange(location: caret, length: 0)
    tv.typingAttributes = attrs
  }

  private func restyleExistingText(on tv: CanvasCardTextView, layout: CanvasCardMetrics.EditorLayout) {
    let attrs = CanvasCardMetrics.typingAttributes(for: layout)
    if tv.textStorage.length == 0 {
      tv.font = layout.font
      tv.textColor = .label
      tv.textAlignment = layout.alignment
      tv.typingAttributes = attrs
      return
    }
    guard tv.markedTextRange == nil else {
      tv.typingAttributes = attrs
      return
    }
    let savedRange = tv.selectedRange
    let fullRange = NSRange(location: 0, length: tv.textStorage.length)
    tv.textStorage.beginEditing()
    tv.textStorage.addAttributes(attrs, range: fullRange)
    tv.textStorage.endEditing()
    let maxLoc = tv.textStorage.length
    let loc = min(savedRange.location, maxLoc)
    tv.selectedRange = NSRange(location: loc, length: min(savedRange.length, maxLoc - loc))
    tv.typingAttributes = attrs
  }

  private var sessionWorldWidth: Double {
    session.screen_width / max(session.zoom, 0.01)
  }

  func reapplyTypingAttributes(to tv: UITextView) {
    let layout = CanvasCardMetrics.editorLayout(style: session.style, zoom: session.zoom, worldWidth: sessionWorldWidth)
    tv.font = layout.font
    tv.textColor = .label
    tv.textAlignment = layout.alignment
    tv.typingAttributes = CanvasCardMetrics.typingAttributes(for: layout)
  }

  func makeUIView(context: Context) -> CanvasCardTextView {
    let tv = CanvasCardTextView()
    tv.delegate = context.coordinator
    tv.accessibilityIdentifier = "canvas-card-text-editor"
    tv.shouldAutoFocus = true
    tv.backgroundColor = .clear
    tv.contentInsetAdjustmentBehavior = .never
    tv.showsVerticalScrollIndicator = false
    tv.showsHorizontalScrollIndicator = false
    tv.bounces = false
    tv.textContainer.lineFragmentPadding = 0

    let layout = CanvasCardMetrics.editorLayout(style: session.style, zoom: session.zoom, worldWidth: sessionWorldWidth)
    configureGeometry(for: tv, style: session.style, insets: layout.insets)
    setContent(on: tv, text: session.text, caretUtf16: session.caret_utf16, layout: layout)

    context.coordinator.lastSyncedText = session.text
    context.coordinator.nodeId = session.node_id
    context.coordinator.lastStyle = session.style
    context.coordinator.lastZoom = session.zoom
    tv.onFinishEditing = { [weak tv, weak coordinator = context.coordinator] in
      guard let tv, let coordinator else { return }
      coordinator.finishEditing(tv)
    }
    DispatchQueue.main.async { [weak tv, weak coordinator = context.coordinator] in
      guard let tv, let coordinator,
        tv.window != nil, !coordinator.isClosing, tv.shouldAutoFocus, !tv.isFirstResponder
      else { return }
      tv.shouldAutoFocus = false
      tv.becomeFirstResponder()
    }
    return tv
  }

  func updateUIView(_ tv: CanvasCardTextView, context: Context) {
    context.coordinator.parent = self
    tv.onFinishEditing = { [weak tv, weak coordinator = context.coordinator] in
      guard let tv, let coordinator else { return }
      coordinator.finishEditing(tv)
    }

    let styleChanged =
      context.coordinator.lastStyle != session.style
      || abs(context.coordinator.lastZoom - session.zoom) > 0.0005
    let nodeChanged = context.coordinator.nodeId != session.node_id
    let remoteTextChanged = tv.markedTextRange == nil && context.coordinator.lastSyncedText != session.text

    guard styleChanged || nodeChanged || remoteTextChanged else { return }

    let layout = CanvasCardMetrics.editorLayout(style: session.style, zoom: session.zoom, worldWidth: sessionWorldWidth)
    configureGeometry(for: tv, style: session.style, insets: layout.insets)
    context.coordinator.lastStyle = session.style
    context.coordinator.lastZoom = session.zoom

    if nodeChanged || remoteTextChanged {
      context.coordinator.nodeId = session.node_id
      if nodeChanged {
        context.coordinator.isClosing = false
        tv.shouldAutoFocus = true
      }
      context.coordinator.lastSyncedText = session.text
      setContent(on: tv, text: session.text, caretUtf16: session.caret_utf16, layout: layout)
      if nodeChanged && tv.window != nil && !context.coordinator.isClosing && !tv.isFirstResponder {
        DispatchQueue.main.async { [weak tv, weak coordinator = context.coordinator] in
          guard let tv, let coordinator,
            tv.window != nil, !coordinator.isClosing, tv.shouldAutoFocus, !tv.isFirstResponder
          else { return }
          tv.shouldAutoFocus = false
          tv.becomeFirstResponder()
        }
      }
    } else if styleChanged {
      restyleExistingText(on: tv, layout: layout)
    }
  }

  @MainActor
  final class Coordinator: NSObject, UITextViewDelegate {
    var parent: NativeCardTextView
    var lastSyncedText = ""
    var nodeId = ""
    var lastStyle: CanvasCardStyle?
    var lastZoom: Double = 0
    var isClosing = false
    var caretFollowPending = false

    init(parent: NativeCardTextView) {
      self.parent = parent
    }

    func scheduleEnsureCaretVisible(_ textView: UITextView) {
      guard !caretFollowPending else { return }
      caretFollowPending = true
      DispatchQueue.main.async { [weak self, weak textView] in
        guard let self else { return }
        self.caretFollowPending = false
        guard let textView, !self.isClosing, textView.window != nil,
          let range = textView.selectedTextRange
        else { return }
        let localCaret = textView.caretRect(for: range.end)
        guard !localCaret.isNull, !localCaret.isInfinite else { return }
        let screenCaret = textView.convert(localCaret, to: nil)
        let viewport = CGRect(origin: .zero, size: self.parent.viewportSize)
        let delta = CanvasViewportFollow.panDelta(target: screenCaret, viewport: viewport)
        if delta.dx != 0 || delta.dy != 0 {
          self.parent.onPan(Double(delta.dx), Double(delta.dy))
        }
      }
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
      if (textView.text ?? "").isEmpty && textView.markedTextRange == nil {
        parent.reapplyTypingAttributes(to: textView)
      }
      syncTextIfNeeded(textView, force: false)
      scheduleEnsureCaretVisible(textView)
    }

    func textViewDidEndEditing(_ textView: UITextView) {
      guard !isClosing else { return }
      isClosing = true
      syncTextIfNeeded(textView, force: true)
      parent.onClose()
    }
  }
}
