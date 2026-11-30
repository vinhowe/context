import SwiftUI

private enum PaletteEntry: Identifiable, Equatable {
  case action(CanvasActionDescriptor)
  case board(BoardSummary)
  case contentHit(BoardSearchHit)

  var id: String {
    switch self {
    case .action(let action): return "action:\(action.id)"
    case .board(let board): return "board:\(board.id)"
    case .contentHit(let hit): return "hit:\(hit.board_id)"
    }
  }
}

/// Concentric native Command Palette (`Cmd+K` / `Cmd+/` or touch/Scribble search icon)
/// unifying Rust actions, local boards, and debounced SQLite FTS5 workspace content search.
struct CommandPaletteView: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let bridge: CanvasEngineBridge
  let session: BoardSessionController
  let viewportSize: CGSize

  @State private var query = ""
  @State private var selectedIndex = 0
  @State private var contentHits: [BoardSearchHit] = []
  @State private var isSearchingContent = false
  @State private var searchSeq = 0
  @State private var searchTask: Task<Void, Never>?

  @FocusState private var searchFocused: Bool
  @FocusState private var listFocused: Bool

  private var actionItems: [CanvasActionDescriptor] {
    bridge.searchActions(query: query)
  }

  private var boardItems: [BoardSummary] {
    let active = session.activeBoards
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if needle.isEmpty {
      return Array(active.prefix(6))
    }
    return active.filter { board in
      board.title.lowercased().contains(needle)
        || board.id.lowercased().contains(needle)
        || board.tags.contains { $0.lowercased().contains(needle) }
    }
  }

  private var allEntries: [PaletteEntry] {
    var out: [PaletteEntry] = []
    out.reserveCapacity(actionItems.count + boardItems.count + contentHits.count)
    for action in actionItems {
      out.append(.action(action))
    }
    for board in boardItems {
      out.append(.board(board))
    }
    for hit in contentHits {
      out.append(.contentHit(hit))
    }
    return out
  }

  private var clampedSelectedIndex: Int {
    guard !allEntries.isEmpty else { return 0 }
    return max(0, min(allEntries.count - 1, selectedIndex))
  }

  private var highlightedEntryId: String? {
    guard !allEntries.isEmpty else { return nil }
    return allEntries[clampedSelectedIndex].id
  }

  private var paletteTopPadding: CGFloat {
    viewportSize.height < 520 ? 16 : min(84, viewportSize.height * 0.12)
  }

  private var listMaxHeight: CGFloat {
    max(120, min(360, viewportSize.height - paletteTopPadding - 76))
  }

  private func copy(_ id: String, fallback: String) -> String {
    review?.entry(id: id)?.template ?? fallback
  }

  var body: some View {
    ZStack(alignment: .top) {
      Color.black.opacity(0.22)
        .ignoresSafeArea()
        .onTapGesture {
          closePalette()
        }

      VStack(spacing: 0) {
        HStack(spacing: 10) {
          Image(systemName: "magnifyingglass")
            .font(.body.weight(.medium))
            .foregroundStyle(.secondary)

          TextField(
            copy("search.placeholder", fallback: "Search actions, boards, and content..."),
            text: $query
          )
          .textFieldStyle(.plain)
          .font(.body)
          .focused($searchFocused)
          .accessibilityIdentifier("palette-search-input")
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
            .accessibilityLabel("Clear search")
            .accessibilityIdentifier("palette-search-clear")
          }

          Button {
            closePalette()
          } label: {
            Text(bridge.hasHardwareKeyboard ? "Esc" : "Done")
              .font(.footnote.weight(.medium))
              .opticalCapTrim(textStyle: .footnote, weight: .medium)
              .foregroundStyle(.secondary)
              .padding(.horizontal, 8)
              .frame(height: 28)
              .background(
                Color.primary.opacity(0.08),
                in: RoundedRectangle(cornerRadius: 6, style: .continuous)
              )
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Close Command Palette")
          .accessibilityIdentifier("palette-close")
        }
        .padding(.horizontal, 12)
        .frame(height: 46)

        Divider()

        ScrollViewReader { proxy in
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 2) {
              if allEntries.isEmpty && !isSearchingContent {
                CopyText(
                  id: "search.empty",
                  fallback: "No matching actions, boards, or content.",
                  textStyle: .subheadline
                )
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 24)
              } else {
                if !actionItems.isEmpty {
                  sectionHeader(id: "search.section_actions", fallback: "Actions")
                  ForEach(Array(actionItems.enumerated()), id: \.element.id) { idx, item in
                    let entryId = PaletteEntry.action(item).id
                    actionRow(item: item, index: idx, highlighted: idx == clampedSelectedIndex)
                      .id(entryId)
                  }
                }

                if !boardItems.isEmpty {
                  let baseOffset = actionItems.count
                  sectionHeader(id: "search.section_boards", fallback: "Boards")
                  ForEach(Array(boardItems.enumerated()), id: \.element.id) { idx, board in
                    let entryIndex = baseOffset + idx
                    let entryId = PaletteEntry.board(board).id
                    boardRow(board: board, index: entryIndex, highlighted: entryIndex == clampedSelectedIndex)
                      .id(entryId)
                  }
                }

                if isSearchingContent || !contentHits.isEmpty {
                  let baseOffset = actionItems.count + boardItems.count
                  sectionHeader(id: "search.section_content", fallback: "Board content")
                  if isSearchingContent && contentHits.isEmpty {
                    HStack(spacing: 8) {
                      ProgressView()
                        .controlSize(.small)
                      CopyText(
                        id: "search.searching",
                        fallback: "Searching boards...",
                        textStyle: .subheadline
                      )
                      .foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 10)
                  } else {
                    ForEach(Array(contentHits.enumerated()), id: \.element.id) { idx, hit in
                      let entryIndex = baseOffset + idx
                      let entryId = PaletteEntry.contentHit(hit).id
                      contentHitRow(hit: hit, index: entryIndex, highlighted: entryIndex == clampedSelectedIndex)
                        .id(entryId)
                    }
                  }
                }
              }
            }
            .padding(6)
          }
          .focusable()
          .focused($listFocused)
          .onKeyPress(phases: .down) { press in
            handleListKeyPress(press)
          }
          .frame(maxHeight: listMaxHeight)
          .onChange(of: highlightedEntryId) { _, nextId in
            if let nextId {
              withAnimation(.easeOut(duration: 0.1)) {
                proxy.scrollTo(nextId, anchor: .center)
              }
            }
          }
        }
      }
      .frame(maxWidth: 480)
      .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .strokeBorder(Color.primary.opacity(0.16), lineWidth: 1)
      )
      .shadow(color: .black.opacity(0.16), radius: 18, y: 8)
      .padding(.top, paletteTopPadding)
      .padding(.bottom, 16)
      .padding(.horizontal, viewportSize.width < 440 ? 12 : 20)
    }
    .frame(width: viewportSize.width, height: viewportSize.height)
    .onKeyPress(phases: .down) { press in
      handleRootKeyPress(press)
    }
    .onAppear {
      #if DEBUG
        query = DebugShotScenario.paletteQuery ?? ""
        searchFocused = !DebugShotScenario.isActive
      #else
        query = ""
        searchFocused = true
      #endif
      selectedIndex = 0
      contentHits = []
      isSearchingContent = false
      listFocused = false
      Task {
        await session.refreshWorkspaceMetadata()
      }
    }
    .onDisappear {
      searchTask?.cancel()
      searchTask = nil
    }
    .onChange(of: query) { _, nextQuery in
      selectedIndex = 0
      scheduleContentSearch(for: nextQuery)
    }
    .onChange(of: allEntries.count) { _, newCount in
      if newCount == 0 {
        selectedIndex = 0
      } else if selectedIndex >= newCount {
        selectedIndex = newCount - 1
      }
    }
  }

  private func sectionHeader(id: String, fallback: String) -> some View {
    CopyText(id: id, fallback: fallback, textStyle: .caption)
      .fontWeight(.semibold)
      .foregroundStyle(.secondary)
      .padding(.horizontal, 10)
      .padding(.top, 6)
      .padding(.bottom, 2)
  }

  private func actionRow(item: CanvasActionDescriptor, index: Int, highlighted: Bool) -> some View {
    let check = item.check
    return Button {
      executeAction(item)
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

        CopyText(
          id: item.copy_id,
          fallback: item.fallback_title,
          opticalCapTrim: true,
          exposeAccessibilityIdentifier: false
        )
          .fontWeight(.medium)
          .lineLimit(1)

        if !item.enabled, let reasonCopyId = item.disabled_reason_copy_id {
          CopyText(
            id: reasonCopyId,
            fallback: "",
            textStyle: .caption,
            opticalCapTrim: true,
            exposeAccessibilityIdentifier: false
          )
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
        selectedIndex = index
      }
    }
    .accessibilityValue(accessibilityValue(for: check))
    .accessibilityAddTraits(check?.kind == .radio && check?.checked == true ? .isSelected : [])
    .accessibilityIdentifier("palette-action-\(item.id)")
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

  private func boardRow(board: BoardSummary, index: Int, highlighted: Bool) -> some View {
    Button {
      openBoard(board.id)
    } label: {
      HStack(spacing: 10) {
        Image(systemName: "square.stack")
          .font(.subheadline.weight(.medium))
          .foregroundStyle(.secondary)

        VStack(alignment: .leading, spacing: 2) {
          Text(board.title)
            .font(.body.weight(.medium))
            .lineLimit(1)
          if !board.tags.isEmpty {
            Text(board.tags.joined(separator: ", "))
              .font(.caption)
              .foregroundStyle(.secondary)
              .lineLimit(1)
          }
        }

        Spacer()

        if board.id == session.activeBoardId {
          CopyText(
            id: "boards.current_badge",
            fallback: "Current",
            textStyle: .caption,
            exposeAccessibilityIdentifier: false
          )
            .fontWeight(.semibold)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .foregroundStyle(Color(uiColor: .systemBackground))
            .background(Color.primary, in: Capsule())
        } else {
          CopyText(
            id: "search.board_badge",
            fallback: "Board",
            textStyle: .caption,
            exposeAccessibilityIdentifier: false
          )
            .foregroundStyle(.secondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Color.primary.opacity(0.08), in: Capsule())
        }
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 6)
      .frame(minHeight: 38)
      .background(
        highlighted ? Color.primary.opacity(0.1) : Color.clear,
        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
      )
      .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
    .buttonStyle(.plain)
    .onHover { hovering in
      if hovering {
        selectedIndex = index
      }
    }
    .accessibilityIdentifier("palette-board-\(board.id)")
  }

  private func contentHitRow(hit: BoardSearchHit, index: Int, highlighted: Bool) -> some View {
    Button {
      openBoard(hit.board_id)
    } label: {
      HStack(spacing: 10) {
        Image(systemName: "doc.text.magnifyingglass")
          .font(.subheadline.weight(.medium))
          .foregroundStyle(.secondary)

        VStack(alignment: .leading, spacing: 2) {
          Text(hit.board_title)
            .font(.body.weight(.medium))
            .lineLimit(1)
          if !hit.snippet.isEmpty {
            Text(hit.snippet)
              .font(.footnote)
              .foregroundStyle(.secondary)
              .lineLimit(2)
          }
        }

        Spacer()

        CopyText(
          id: "search.hit_badge",
          fallback: "Content",
          textStyle: .caption,
          exposeAccessibilityIdentifier: false
        )
          .foregroundStyle(.secondary)
          .padding(.horizontal, 6)
          .padding(.vertical, 2)
          .background(Color.primary.opacity(0.08), in: Capsule())
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 6)
      .frame(minHeight: 38)
      .background(
        highlighted ? Color.primary.opacity(0.1) : Color.clear,
        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
      )
      .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
    .buttonStyle(.plain)
    .onHover { hovering in
      if hovering {
        selectedIndex = index
      }
    }
    .accessibilityIdentifier("palette-hit-\(hit.board_id)")
  }

  private func scheduleContentSearch(for rawQuery: String) {
    searchTask?.cancel()
    searchSeq &+= 1
    let seq = searchSeq
    let trimmed = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines)

    guard !trimmed.isEmpty else {
      contentHits = []
      isSearchingContent = false
      return
    }

    isSearchingContent = true
    let api = session.api
    searchTask = Task {
      try? await Task.sleep(for: .milliseconds(150))
      guard !Task.isCancelled else { return }

      let hits =
        (try? await api.searchWorkspace(
          query: trimmed,
          limit: 12,
          includeArchived: false
        )) ?? []

      guard !Task.isCancelled, seq == searchSeq else { return }
      contentHits = hits
      isSearchingContent = false
    }
  }

  private func handleListKeyPress(_ press: KeyPress) -> KeyPress.Result {
    if press.key == .return {
      guard !allEntries.isEmpty else { return .ignored }
      runSelected()
      return .handled
    }
    if press.modifiers.isEmpty {
      if press.key == KeyEquivalent("j") || press.characters.lowercased() == "j" {
        stepSelection(delta: 1)
        return .handled
      }
      if press.key == KeyEquivalent("k") || press.characters.lowercased() == "k" {
        stepSelection(delta: -1)
        return .handled
      }
    }
    return .ignored
  }

  private func handleRootKeyPress(_ press: KeyPress) -> KeyPress.Result {
    let hasCtrl = press.modifiers.contains(.control)

    if press.key == .downArrow
      || (hasCtrl && (press.key == KeyEquivalent("j") || press.key == KeyEquivalent("n")))
    {
      stepSelection(delta: 1)
      return .handled
    }
    if press.key == .upArrow
      || (hasCtrl && (press.key == KeyEquivalent("k") || press.key == KeyEquivalent("p")))
    {
      stepSelection(delta: -1)
      return .handled
    }
    if press.key == .escape {
      if searchFocused {
        searchFocused = false
        listFocused = true
        return .handled
      }
      closePalette()
      return .handled
    }
    return .ignored
  }

  private func stepSelection(delta: Int) {
    let count = allEntries.count
    guard count > 0 else { return }
    selectedIndex = BoardSwitcherModel.stepIndex(
      current: clampedSelectedIndex,
      delta: delta,
      count: count
    )
  }

  private func runSelected() {
    guard !allEntries.isEmpty else { return }
    switch allEntries[clampedSelectedIndex] {
    case .action(let item):
      executeAction(item)
    case .board(let board):
      openBoard(board.id)
    case .contentHit(let hit):
      openBoard(hit.board_id)
    }
  }

  private func executeAction(_ item: CanvasActionDescriptor) {
    guard item.enabled else { return }
    bridge.runAction(
      id: item.id,
      viewportW: viewportSize.width,
      viewportH: viewportSize.height,
      source: .palette
    )
    closePalette()
  }

  private func openBoard(_ boardId: String) {
    closePalette()
    session.switchToBoard(boardId)
  }

  private func closePalette() {
    searchTask?.cancel()
    searchTask = nil
    bridge.isPaletteOpen = false
  }
}
