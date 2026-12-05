import SwiftUI

extension View {
  func roundedCardChrome(
    radius: CGFloat = 8,
    fill: Color = Color(uiColor: .secondarySystemBackground),
    borderOpacity: Double = 0.12
  ) -> some View {
    let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
    return background(fill, in: shape)
      .overlay(shape.strokeBorder(Color.primary.opacity(borderOpacity), lineWidth: 1))
  }

  @ViewBuilder
  func optionalAccessibilityIdentifier(_ identifier: String?) -> some View {
    if let identifier { accessibilityIdentifier(identifier) } else { self }
  }
}

/// Shared search input row (magnifying glass, plain text field, clear button, optional trailing slot)
/// used by both `BoardSwitcherView` and `CommandPaletteView`.
struct CanvasSearchField<Trailing: View>: View {
  let placeholder: String
  @Binding var query: String
  let focus: FocusState<Bool>.Binding
  var spacing: CGFloat = 8
  var inputIdentifier: String? = nil
  var clearIdentifier: String? = nil
  var clearAccessibilityLabel: String? = nil
  let onSubmit: () -> Void
  @ViewBuilder var trailing: () -> Trailing

  var body: some View {
    HStack(spacing: spacing) {
      ContextIcon(.search, size: 16).foregroundStyle(.secondary)
      TextField(placeholder, text: $query)
        .textFieldStyle(.plain)
        .font(.body)
        .focused(focus)
        .optionalAccessibilityIdentifier(inputIdentifier)
        .onSubmit(onSubmit)
      if !query.isEmpty {
        Button { query = "" } label: {
          ContextIcon(.circleX, size: 16).foregroundStyle(.secondary)
        }
        .buttonStyle(.plain)
        .optionalAccessibilityIdentifier(clearIdentifier)
        .accessibilityLabel(clearAccessibilityLabel ?? "Clear")
      }
      trailing()
    }
  }
}

extension CanvasSearchField where Trailing == EmptyView {
  init(
    placeholder: String,
    query: Binding<String>,
    focus: FocusState<Bool>.Binding,
    spacing: CGFloat = 8,
    inputIdentifier: String? = nil,
    clearIdentifier: String? = nil,
    clearAccessibilityLabel: String? = nil,
    onSubmit: @escaping () -> Void
  ) {
    self.init(
      placeholder: placeholder,
      query: query,
      focus: focus,
      spacing: spacing,
      inputIdentifier: inputIdentifier,
      clearIdentifier: clearIdentifier,
      clearAccessibilityLabel: clearAccessibilityLabel,
      onSubmit: onSubmit,
      trailing: { EmptyView() }
    )
  }
}

/// Shared capsule badge used across board switcher rows and command palette rows.
struct CanvasStatusBadge: View {
  let id: String
  let fallback: String
  var inverted: Bool = false
  var exposeAccessibilityIdentifier: Bool = false

  var body: some View {
    CopyText(id: id, fallback: fallback, textStyle: .caption, exposeAccessibilityIdentifier: exposeAccessibilityIdentifier)
      .fontWeight(inverted ? .semibold : .regular)
      .padding(.horizontal, 6)
      .padding(.vertical, 2)
      .foregroundStyle(inverted ? Color(uiColor: .systemBackground) : .secondary)
      .background(inverted ? Color.primary : Color.primary.opacity(0.08), in: Capsule())
  }
}

/// Shared folder actions menu items (Rename, optional New board, Delete) for folder pills and section headers.
struct FolderActionsMenu: View {
  let review: ReviewStore?
  let onRename: () -> Void
  var onNewBoard: (() -> Void)? = nil
  let onDelete: () -> Void

  private func copy(_ id: String, fallback: String) -> String {
    review?.text(id: id, fallback: fallback) ?? fallback
  }

  var body: some View {
    Button(action: onRename) {
      ContextIconLabel(copy("folders.rename_placeholder", fallback: "Rename folder"), icon: .pencil)
    }
    if let onNewBoard {
      Button(action: onNewBoard) {
        ContextIconLabel(copy("boards.new_board", fallback: "New board"), icon: .plus)
      }
      Divider()
    }
    Button(role: .destructive, action: onDelete) {
      ContextIconLabel(copy("boards.delete", fallback: "Delete"), icon: .trash)
    }
  }
}
