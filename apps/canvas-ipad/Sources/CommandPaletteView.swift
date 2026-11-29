import SwiftUI

/// Concentric native Command Palette (`Cmd+K` / `Cmd+/` or touch/Scribble search icon).
/// Displays keyboard shortcut badges only when a physical keyboard is attached.
struct CommandPaletteView: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let bridge: CanvasEngineBridge
  let viewportSize: CGSize

  @State private var query = ""
  @State private var selectedIndex = 0
  @FocusState private var searchFocused: Bool

  private var results: [CanvasActionDescriptor] {
    bridge.searchActions(query: query)
  }

  private var placeholderText: String {
    review?.entry(id: "palette.placeholder")?.template ?? "Search commands..."
  }

  var body: some View {
    ZStack(alignment: .top) {
      Color.black.opacity(0.22)
        .ignoresSafeArea()
        .onTapGesture {
          bridge.isPaletteOpen = false
        }

      VStack(spacing: 0) {
        HStack(spacing: 10) {
          Image(systemName: "magnifyingglass")
            .font(.body.weight(.medium))
            .foregroundStyle(.secondary)

          TextField(placeholderText, text: $query)
            .textFieldStyle(.plain)
            .font(.body)
            .focused($searchFocused)
            .onSubmit {
              runSelected()
            }

          if !query.isEmpty {
            Button {
              query = ""
            } label: {
              Image(systemName: "xmark.circle.fill")
                .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
          }

          Button {
            bridge.isPaletteOpen = false
          } label: {
            Text(bridge.hasHardwareKeyboard ? "Esc" : "Done")
              .font(.footnote.weight(.medium))
              .opticalCapTrim(textStyle: .footnote, weight: .medium)
              .foregroundStyle(.secondary)
              .padding(.horizontal, 8)
              .frame(height: 28)
              .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
          }
          .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .frame(height: 46)

        Divider()

        ScrollView {
          LazyVStack(spacing: 2) {
            if results.isEmpty {
              CopyText(id: "palette.empty", fallback: "No matching commands", textStyle: .subheadline)
                .foregroundStyle(.secondary)
                .padding(.vertical, 24)
            } else {
              ForEach(Array(results.enumerated()), id: \.element.id) { idx, item in
                paletteRow(item: item, idx: idx, highlighted: idx == selectedIndex)
              }
            }
          }
          .padding(6)
        }
        .frame(maxHeight: 320)
      }
      .frame(maxWidth: 460)
      .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .strokeBorder(Color.primary.opacity(0.16), lineWidth: 1)
      )
      .shadow(color: .black.opacity(0.16), radius: 18, y: 8)
      .padding(.top, 84)
      .padding(.horizontal, 20)
    }
    .frame(width: viewportSize.width, height: viewportSize.height)
    .onAppear {
      #if DEBUG
        query = DebugShotScenario.paletteQuery ?? ""
        searchFocused = !DebugShotScenario.isActive
      #else
        query = ""
        searchFocused = true
      #endif
      selectedIndex = 0
    }
    .onChange(of: query) { _, _ in
      selectedIndex = 0
    }
    .onKeyPress(.downArrow) {
      moveSelection(delta: 1)
      return .handled
    }
    .onKeyPress(.upArrow) {
      moveSelection(delta: -1)
      return .handled
    }
    .onKeyPress(characters: CharacterSet(charactersIn: "jknpJKNP"), phases: .down) { press in
      guard press.modifiers.contains(.control) else { return .ignored }
      let lower = press.characters.lowercased()
      if lower == "j" || lower == "n" {
        moveSelection(delta: 1)
        return .handled
      }
      if lower == "k" || lower == "p" {
        moveSelection(delta: -1)
        return .handled
      }
      return .ignored
    }
    .onKeyPress(.escape) {
      bridge.isPaletteOpen = false
      return .handled
    }
  }

  private func moveSelection(delta: Int) {
    guard !results.isEmpty else { return }
    selectedIndex = (selectedIndex + delta + results.count) % results.count
  }

  private func paletteRow(item: CanvasActionDescriptor, idx: Int, highlighted: Bool) -> some View {
    let check = item.check
    return Button {
      execute(item)
    } label: {
      HStack(spacing: 10) {
        if let check {
          switch check.kind {
          case .checkbox:
            let filled = check.checked || check.isMixed
            ZStack {
              RoundedRectangle(cornerRadius: 4, style: .continuous)
                .fill(filled ? Color.primary : Color.clear)
                .overlay(
                  RoundedRectangle(cornerRadius: 4, style: .continuous)
                    .strokeBorder(Color.primary.opacity(filled ? 1.0 : 0.32), lineWidth: 1)
                )
              if check.isMixed {
                Image(systemName: "minus")
                  .font(.system(size: 9, weight: .bold))
                  .foregroundStyle(Color(uiColor: .systemBackground))
              } else if check.checked {
                Image(systemName: "checkmark")
                  .font(.system(size: 9, weight: .bold))
                  .foregroundStyle(Color(uiColor: .systemBackground))
              }
            }
            .frame(width: 15, height: 15)
            .accessibilityHidden(true)

          case .radio:
            if check.checked {
              Image(systemName: "checkmark")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Color.primary)
                .accessibilityHidden(true)
            }
          }
        }

        CopyText(id: item.copy_id, fallback: item.fallback_title, opticalCapTrim: true)
          .fontWeight(.medium)
          .lineLimit(1)

        if !item.enabled, let reasonCopyId = item.disabled_reason_copy_id {
          CopyText(id: reasonCopyId, fallback: "", textStyle: .caption, opticalCapTrim: true)
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }

        Spacer(minLength: 8)

        Text(item.category)
          .font(.footnote)
          .opticalCapTrim(textStyle: .footnote)
          .foregroundStyle(.secondary)

        if bridge.hasHardwareKeyboard, let shortcut = item.shortcut, !shortcut.isEmpty {
          ShortcutKeycapsView(shortcut: shortcut)
        }
      }
      .padding(.horizontal, 10)
      .frame(minHeight: 38)
      .background(
        highlighted ? Color.primary.opacity(0.1) : Color.clear,
        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
      )
      .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      .opacity(item.enabled ? 1.0 : 0.42)
    }
    .buttonStyle(.plain)
    .disabled(!item.enabled)
    .onHover { hovering in
      if hovering {
        selectedIndex = idx
      }
    }
    .accessibilityValue(accessibilityValue(for: check))
    .accessibilityAddTraits(check?.kind == .radio && check?.checked == true ? .isSelected : [])
  }

  private func accessibilityValue(for check: CanvasActionCheckState?) -> String {
    guard let check else { return "" }
    switch check.kind {
    case .checkbox:
      if check.isMixed { return "Mixed" }
      return check.checked ? "On" : "Off"
    case .radio:
      return check.checked ? "Selected" : ""
    }
  }

  private func runSelected() {
    guard selectedIndex >= 0, selectedIndex < results.count else { return }
    execute(results[selectedIndex])
  }

  private func execute(_ item: CanvasActionDescriptor) {
    guard item.enabled else { return }
    bridge.runAction(id: item.id, viewportW: viewportSize.width, viewportH: viewportSize.height)
    bridge.isPaletteOpen = false
  }
}
