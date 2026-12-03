import Foundation
import Observation
import SwiftUI

/// Mirror of Rust `canvas_engine::InvocationSource` (`0=shortcut, 1=palette, 2=menu, 3=toolbar`).
enum CanvasInvocationSource: UInt8, Sendable {
  case shortcut = 0
  case palette = 1
  case menu = 2
  case toolbar = 3
}

/// Mirror of Rust `canvas_engine::ToastTone`.
enum CanvasToastTone: String, Codable, Equatable, Sendable {
  case neutral
  case blocked
}

/// Mirror of Rust `canvas_engine::ActionToast` emitted by the Feedback Delta policy.
struct CanvasActionToast: Codable, Equatable, Sendable {
  let copy_id: String
  let variant: String?
  let fallback: String
  let tone: CanvasToastTone
}

/// Mirror of Rust `canvas_engine::ActionOutcome` returned by `canvas_run_action_with_source_json`.
struct CanvasActionOutcome: Decodable, Equatable, Sendable {
  let effect: String
  let handled: Bool
  let prefs_changed: Bool
  let toast: CanvasActionToast?
}

/// Mirror of Rust `canvas_engine::KeyOutcome` returned by `canvas_handle_key_down_json`.
struct CanvasKeyOutcome: Decodable, Equatable, Sendable {
  let handled: Bool
  let effect: String
  let action_id: String?
  let space_pan: Bool?
  let prefs_changed: Bool
  let toast: CanvasActionToast?
}

/// Mirror of Rust `canvas_engine::DoubleClickOutcome` returned by `canvas_resolve_double_click_at_json`.
struct CanvasDoubleClickOutcome: Decodable, Equatable, Sendable {
  let kind: String
  let node_id: String?
  let group_id: String?
  let session: CanvasEditSession?
}

/// Single-slot bottom-center canvas toast coordinator matching Web `CanvasToastController`:
/// new toasts immediately replace any visible toast and cancel the prior ~2.0s auto-dismiss timer.
@MainActor
@Observable
final class CanvasToastController {
  struct ActiveToast: Identifiable, Equatable, Sendable {
    let id: UInt64
    let payload: CanvasActionToast
  }

  private(set) var activeToast: ActiveToast?
  @ObservationIgnored private var nextId: UInt64 = 1
  @ObservationIgnored private var dismissTask: Task<Void, Never>?

  func show(_ payload: CanvasActionToast, durationMs: UInt64 = 2_000) {
    dismissTask?.cancel()
    dismissTask = nil

    let id = nextId
    nextId &+= 1
    withAnimation(.easeOut(duration: 0.14)) {
      activeToast = ActiveToast(id: id, payload: payload)
    }

    guard durationMs > 0 else { return }
    dismissTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(durationMs))
      guard !Task.isCancelled, let self, self.activeToast?.id == id else { return }
      withAnimation(.easeOut(duration: 0.16)) {
        self.activeToast = nil
      }
      self.dismissTask = nil
    }
  }

  func dismiss() {
    dismissTask?.cancel()
    dismissTask = nil
    if activeToast != nil {
      withAnimation(.easeOut(duration: 0.12)) {
        activeToast = nil
      }
    }
  }
}

/// Non-blocking single-slot bottom-center toast pill styled with pure achromatic inverted chrome,
/// Concentric Geometry (`R_outer = 10pt`), SF Symbol icon, and `.opticalCapTrim`.
struct CanvasToastOverlay: View {
  @Environment(\.colorScheme) private var colorScheme

  let controller: CanvasToastController

  private var isDark: Bool {
    colorScheme == .dark
  }

  private var textColor: Color {
    DesignTokens.podInvertedFg.color(isDark: isDark)
  }

  private func iconName(for toast: CanvasActionToast) -> ContextIconName {
    switch toast.tone {
    case .blocked:
      toast.copy_id == "toast.view_only" ? .eye : .lock
    case .neutral:
      .check
    }
  }

  var body: some View {
    if let active = controller.activeToast {
      HStack(spacing: 6) {
        ContextIcon(iconName(for: active.payload), size: 14, strokeWidth: 2.25)
          .foregroundStyle(textColor.opacity(0.85))

        CopyText(
          id: active.payload.copy_id,
          fallback: active.payload.fallback,
          variant: active.payload.variant,
          textStyle: .footnote,
          bold: true,
          opticalCapTrim: true
        )
        .foregroundStyle(textColor)
        .lineLimit(1)
      }
      .padding(.horizontal, 12)
      .frame(minHeight: 32)
      .surfacePodInverted(cornerRadius: DesignTokens.radiusPodControl)
      .id(active.id)
      .transition(.opacity.combined(with: .scale(scale: 0.96)))
      .allowsHitTesting(false)
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("canvas-toast:\(active.payload.copy_id)")
    }
  }
}
