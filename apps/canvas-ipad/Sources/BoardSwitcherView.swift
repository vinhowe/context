import SwiftUI

enum BoardSwitcherFolderFilter: Equatable, Hashable, Sendable {
  case all
  case rootOnly
  case folder(String)
}

struct BoardSwitcherGroup: Identifiable, Equatable, Sendable {
  let id: String
  let folder: FolderSummary?
  let boards: [BoardSummary]
}

enum BoardSwitcherRow: Identifiable, Equatable, Sendable {
  case header(id: String, folder: FolderSummary?)
  case board(BoardSummary)

  var id: String {
    switch self {
    case .header(let id, _): return "header:\(id)"
    case .board(let board): return "board:\(board.id)"
    }
  }
}

enum BoardSwitcherModel {
  static func parseTagsInput(_ raw: String) -> [String] {
    var seen: Set<String> = []
    var result: [String] = []
    for part in raw.split(separator: ",") {
      let trimmed = part.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty, !seen.contains(trimmed) else { continue }
      seen.insert(trimmed)
      result.append(trimmed)
    }
    return result
  }

  static func formatTagsInput(_ tags: [String]) -> String {
    tags.joined(separator: ", ")
  }

  static func resolveNextFolderFilter(
    current: BoardSwitcherFolderFilter,
    deletedFolderId: String
  ) -> BoardSwitcherFolderFilter {
    if current == .folder(deletedFolderId) {
      return .all
    }
    return current
  }

  static func stepIndex(current: Int, delta: Int, count: Int) -> Int {
    guard count > 0 else { return 0 }
    let clamped = max(0, min(count - 1, current))
    return ((clamped + delta) % count + count) % count
  }

  static func filterAndGroupBoards(
    boards: [BoardSummary],
    folders: [FolderSummary],
    query: String,
    folderFilter: BoardSwitcherFolderFilter,
    showArchived: Bool
  ) -> [BoardSwitcherGroup] {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let filtered = boards.filter { board in
      if !showArchived && board.archived {
        return false
      }
      switch folderFilter {
      case .all:
        break
      case .rootOnly:
        if board.parent_folder_id != nil { return false }
      case .folder(let targetFolderId):
        if board.parent_folder_id != targetFolderId { return false }
      }
      if !needle.isEmpty {
        let titleMatch = board.title.lowercased().contains(needle)
        let idMatch = board.id.lowercased().contains(needle)
        let tagMatch = board.tags.contains { $0.lowercased().contains(needle) }
        if !titleMatch && !idMatch && !tagMatch {
          return false
        }
      }
      return true
    }

    var byFolder: [String: [BoardSummary]] = [:]
    var unfiled: [BoardSummary] = []
    let folderIds = Set(folders.map(\.id))

    for board in filtered {
      if let fid = board.parent_folder_id, folderIds.contains(fid) {
        byFolder[fid, default: []].append(board)
      } else {
        unfiled.append(board)
      }
    }

    var groups: [BoardSwitcherGroup] = []
    for folder in folders {
      if let list = byFolder[folder.id], !list.isEmpty {
        groups.append(BoardSwitcherGroup(id: folder.id, folder: folder, boards: list))
      }
    }
    if !unfiled.isEmpty {
      groups.append(BoardSwitcherGroup(id: "__unfiled__", folder: nil, boards: unfiled))
    }
    return groups
  }

  static func flattenRows(from groups: [BoardSwitcherGroup]) -> [BoardSwitcherRow] {
    var rows: [BoardSwitcherRow] = []
    for group in groups {
      rows.append(.header(id: group.id, folder: group.folder))
      for board in group.boards {
        rows.append(.board(board))
      }
    }
    return rows
  }

  static func flattenBoards(from groups: [BoardSwitcherGroup]) -> [BoardSummary] {
    groups.flatMap(\.boards)
  }
}

private enum SwitcherFormMode: Identifiable, Equatable {
  case createBoard(defaultFolderId: String?)
  case editBoard(BoardSummary)
  case createFolder(defaultParentId: String?)
  case renameFolder(FolderSummary)

  var id: String {
    switch self {
    case .createBoard(let fid): return "createBoard:\(fid ?? "root")"
    case .editBoard(let board): return "editBoard:\(board.id)"
    case .createFolder(let pid): return "createFolder:\(pid ?? "root")"
    case .renameFolder(let folder): return "renameFolder:\(folder.id)"
    }
  }
}

private enum PendingDeleteTarget: Identifiable, Equatable {
  case board(BoardSummary)
  case folder(FolderSummary)

  var id: String {
    switch self {
    case .board(let board): return "board:\(board.id)"
    case .folder(let folder): return "folder:\(folder.id)"
    }
  }
}

/// HIG-compliant iPad Board Switcher & Workspace Manager (Board CRUD, Folder CRUD, Tagging, Archive, Vim/Keyboard Nav).
struct BoardSwitcherView: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let session: BoardSessionController

  @State private var query = ""
  @State private var folderFilter: BoardSwitcherFolderFilter = .all
  @State private var showArchived = false
  @State private var selectedIndex = 0
  @State private var activeForm: SwitcherFormMode?
  @State private var pendingDelete: PendingDeleteTarget?
  @State private var actionError: String?
  @State private var isLoading = false

  @FocusState private var filterFocused: Bool
  @FocusState private var listFocused: Bool

  private var groups: [BoardSwitcherGroup] {
    BoardSwitcherModel.filterAndGroupBoards(
      boards: session.boards,
      folders: session.folders,
      query: query,
      folderFilter: folderFilter,
      showArchived: showArchived
    )
  }

  private var flatBoards: [BoardSummary] {
    BoardSwitcherModel.flattenBoards(from: groups)
  }

  private var clampedSelectedIndex: Int {
    guard !flatBoards.isEmpty else { return 0 }
    return max(0, min(flatBoards.count - 1, selectedIndex))
  }

  private var highlightedBoardId: String? {
    guard !flatBoards.isEmpty else { return nil }
    return flatBoards[clampedSelectedIndex].id
  }

  private var selectedFolderFilterId: String? {
    switch folderFilter {
    case .folder(let fid): return fid
    case .all, .rootOnly: return nil
    }
  }

  private func copy(_ id: String, fallback: String, params: [String: String] = [:]) -> String {
    review?.text(id: id, fallback: fallback, params: params) ?? ReviewStore.interpolate(
      fallback,
      params: params
    )
  }

  private var deleteDialogTitle: String {
    switch pendingDelete {
    case .board(let board):
      return copy(
        "boards.delete_confirm",
        fallback: "Delete board “{title}”?",
        params: ["title": board.title]
      )
    case .folder(let folder):
      return copy(
        "folders.delete_confirm",
        fallback: "Delete folder “{name}”?",
        params: ["name": folder.name]
      )
    case nil:
      return ""
    }
  }

  var body: some View {
    NavigationStack {
      VStack(spacing: 12) {
        headerControls

        if let actionError {
          HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle")
              .font(.footnote.weight(.medium))
            Text(actionError)
              .font(.footnote)
              .lineLimit(2)
            Spacer()
            Button {
              self.actionError = nil
            } label: {
              Image(systemName: "xmark")
                .font(.caption.weight(.semibold))
            }
            .buttonStyle(.plain)
          }
          .foregroundStyle(.primary)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(
            Color(uiColor: .secondarySystemBackground),
            in: RoundedRectangle(cornerRadius: 8, style: .continuous)
          )
          .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
              .strokeBorder(Color.primary.opacity(0.14), lineWidth: 1)
          )
          .padding(.horizontal, 16)
        }

        boardListContainer
      }
      .padding(.top, 8)
      .padding(.bottom, 16)
      .background(Color(uiColor: .systemBackground))
      .navigationTitle(copy("boards.switcher_title", fallback: "Boards"))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(copy("boards.cancel", fallback: "Cancel")) {
            dismiss()
          }
        }
        ToolbarItemGroup(placement: .primaryAction) {
          Button {
            activeForm = .createFolder(defaultParentId: selectedFolderFilterId)
          } label: {
            Label(copy("folders.new_folder", fallback: "New folder"), systemImage: "folder.badge.plus")
          }

          Button {
            activeForm = .createBoard(defaultFolderId: selectedFolderFilterId)
          } label: {
            Label(copy("boards.new_board", fallback: "New board"), systemImage: "plus")
          }
        }
      }
      .onKeyPress(phases: .down) { press in
        handleRootKeyPress(press)
      }
    }
    .task {
      syncInitialSelection()
      filterFocused = true
      let priorHighlightedId = highlightedBoardId
      isLoading = true
      await session.refreshWorkspaceMetadata()
      isLoading = false
      if let priorHighlightedId,
        let preservedIdx = flatBoards.firstIndex(where: { $0.id == priorHighlightedId })
      {
        selectedIndex = preservedIdx
      } else {
        syncInitialSelection()
      }
    }
    .onChange(of: query) { _, _ in
      selectedIndex = 0
    }
    .onChange(of: folderFilter) { _, _ in
      selectedIndex = 0
    }
    .onChange(of: showArchived) { _, _ in
      selectedIndex = 0
    }
    .sheet(item: $activeForm) { mode in
      SwitcherFormSheet(
        mode: mode,
        folders: session.folders,
        api: session.api,
        review: review,
        onSavedBoard: { board, isCreated in
          await session.refreshWorkspaceMetadata()
          if isCreated {
            session.switchToBoard(board.id)
            dismiss()
          }
        },
        onSavedFolder: { _ in
          await session.refreshWorkspaceMetadata()
        }
      )
    }
    .confirmationDialog(
      deleteDialogTitle,
      isPresented: Binding(
        get: { pendingDelete != nil },
        set: { if !$0 { pendingDelete = nil } }
      ),
      titleVisibility: .visible
    ) {
      if let target = pendingDelete {
        Button(
          copy("boards.delete_confirm_action", fallback: "Confirm delete"),
          role: .destructive
        ) {
          pendingDelete = nil
          switch target {
          case .board(let board):
            Task { await deleteBoard(board) }
          case .folder(let folder):
            Task { await deleteFolder(folder) }
          }
        }
      }
      Button(copy("boards.cancel", fallback: "Cancel"), role: .cancel) {
        pendingDelete = nil
      }
    }
  }

  private var headerControls: some View {
    VStack(alignment: .leading, spacing: 10) {
      CopyText(
        id: "boards.switcher_subtitle",
        fallback: "Switch boards, organize folders, and manage tags",
        textStyle: .subheadline
      )
      .foregroundStyle(.secondary)
      .padding(.horizontal, 16)

      HStack(spacing: 10) {
        HStack(spacing: 8) {
          Image(systemName: "magnifyingglass")
            .font(.body.weight(.medium))
            .foregroundStyle(.secondary)

          TextField(
            copy("boards.filter_placeholder", fallback: "Filter boards or tags..."),
            text: $query
          )
          .textFieldStyle(.plain)
          .font(.body)
          .focused($filterFocused)
          .onSubmit {
            openHighlightedBoard()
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
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 36)
        .background(
          Color(uiColor: .secondarySystemBackground),
          in: RoundedRectangle(cornerRadius: 8, style: .continuous)
        )
        .overlay(
          RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder(Color.primary.opacity(0.12), lineWidth: 1)
        )

        Toggle(isOn: $showArchived) {
          CopyText(id: "boards.show_archived", fallback: "Show archived", textStyle: .subheadline)
        }
        .toggleStyle(.button)
        .buttonStyle(ConcentricBarButtonStyle(active: showArchived))
        .overlay(
          RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder(Color.primary.opacity(0.14), lineWidth: 1)
        )
      }
      .padding(.horizontal, 16)

      folderFilterBar
    }
  }

  private var folderFilterBar: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 6) {
        folderPill(
          label: copy("boards.all_view", fallback: "All"),
          systemImage: "square.grid.2x2",
          count: nil,
          active: folderFilter == .all
        ) {
          folderFilter = .all
        }

        folderPill(
          label: copy("boards.unfiled_section", fallback: "Unfiled"),
          systemImage: "tray",
          count: nil,
          active: folderFilter == .rootOnly
        ) {
          folderFilter = .rootOnly
        }

        ForEach(session.folders) { folder in
          folderPill(
            label: folder.name,
            systemImage: "folder",
            count: folder.board_count,
            active: folderFilter == .folder(folder.id)
          ) {
            folderFilter = .folder(folder.id)
          }
          .contextMenu {
            Button {
              activeForm = .renameFolder(folder)
            } label: {
              Label(copy("folders.rename_placeholder", fallback: "Rename folder"), systemImage: "pencil")
            }
            Button(role: .destructive) {
              pendingDelete = .folder(folder)
            } label: {
              Label(copy("boards.delete", fallback: "Delete"), systemImage: "trash")
            }
          }
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 2)
    }
  }

  private func folderPill(
    label: String,
    systemImage: String,
    count: Int?,
    active: Bool,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 6) {
        Image(systemName: systemImage)
          .font(.caption.weight(.medium))
        Text(label)
          .font(.subheadline.weight(.medium))
          .lineLimit(1)
        if let count {
          Text("\(count)")
            .font(.caption.monospacedDigit())
            .foregroundStyle(active ? Color(uiColor: .systemBackground).opacity(0.8) : .secondary)
        }
      }
      .padding(.horizontal, 10)
      .frame(minHeight: 32)
      .foregroundStyle(active ? Color(uiColor: .systemBackground) : Color.primary)
      .background(
        active ? Color.primary : Color(uiColor: .secondarySystemBackground),
        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 8, style: .continuous)
          .strokeBorder(Color.primary.opacity(active ? 0 : 0.12), lineWidth: 1)
      )
    }
    .buttonStyle(.plain)
  }

  private var boardListContainer: some View {
    ScrollViewReader { proxy in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 4) {
          if isLoading && session.boards.isEmpty {
            HStack {
              Spacer()
              ProgressView()
                .padding(.vertical, 32)
              Spacer()
            }
          } else if flatBoards.isEmpty {
            VStack(spacing: 12) {
              Image(systemName: "square.stack")
                .font(.title2)
                .foregroundStyle(.secondary)
              CopyText(id: "boards.empty", fallback: "No boards match", textStyle: .subheadline)
                .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 40)
          } else {
            ForEach(groups) { group in
              sectionHeader(for: group)
              ForEach(group.boards) { board in
                boardRow(board: board, highlighted: board.id == highlightedBoardId)
                  .id(board.id)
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
      .background(
        Color(uiColor: .secondarySystemBackground).opacity(0.65),
        in: RoundedRectangle(cornerRadius: 14, style: .continuous)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 14, style: .continuous)
          .strokeBorder(Color.primary.opacity(0.12), lineWidth: 1)
      )
      .padding(.horizontal, 16)
      .onChange(of: highlightedBoardId) { _, nextId in
        if let nextId {
          withAnimation(.easeOut(duration: 0.12)) {
            proxy.scrollTo(nextId, anchor: .center)
          }
        }
      }
    }
  }

  @ViewBuilder
  private func sectionHeader(for group: BoardSwitcherGroup) -> some View {
    HStack(spacing: 6) {
      if let folder = group.folder {
        Image(systemName: "folder")
          .font(.caption.weight(.medium))
          .foregroundStyle(.secondary)
        Text(folder.name)
          .font(.footnote.weight(.semibold))
          .foregroundStyle(.secondary)
        Spacer()
        Menu {
          Button {
            activeForm = .renameFolder(folder)
          } label: {
            Label(copy("folders.rename_placeholder", fallback: "Rename folder"), systemImage: "pencil")
          }
          Button {
            activeForm = .createBoard(defaultFolderId: folder.id)
          } label: {
            Label(copy("boards.new_board", fallback: "New board"), systemImage: "plus")
          }
          Divider()
          Button(role: .destructive) {
            pendingDelete = .folder(folder)
          } label: {
            Label(copy("boards.delete", fallback: "Delete"), systemImage: "trash")
          }
        } label: {
          Image(systemName: "ellipsis")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(.secondary)
            .frame(width: 28, height: 24)
            .contentShape(Rectangle())
        }
      } else {
        Image(systemName: "tray")
          .font(.caption.weight(.medium))
          .foregroundStyle(.secondary)
        CopyText(id: "boards.unfiled_section", fallback: "Unfiled", textStyle: .footnote)
          .fontWeight(.semibold)
          .foregroundStyle(.secondary)
        Spacer()
      }
    }
    .padding(.horizontal, 10)
    .padding(.top, 8)
    .padding(.bottom, 2)
  }

  private func boardRow(board: BoardSummary, highlighted: Bool) -> some View {
    let isCurrent = board.id == session.activeBoardId
    return HStack(spacing: 10) {
      Button {
        session.switchToBoard(board.id)
        dismiss()
      } label: {
        HStack(spacing: 10) {
          Image(systemName: board.archived ? "archivebox" : "square.stack")
            .font(.body.weight(.medium))
            .foregroundStyle(isCurrent ? .primary : .secondary)
            .frame(width: 22)

          VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
              Text(board.title)
                .font(.body.weight(.medium))
                .foregroundStyle(.primary)
                .lineLimit(1)

              if isCurrent {
                CopyText(id: "boards.current_badge", fallback: "Current", textStyle: .caption)
                  .fontWeight(.semibold)
                  .padding(.horizontal, 6)
                  .padding(.vertical, 2)
                  .foregroundStyle(Color(uiColor: .systemBackground))
                  .background(Color.primary, in: Capsule())
              }

              if board.archived {
                CopyText(id: "boards.archived_badge", fallback: "Archived", textStyle: .caption)
                  .padding(.horizontal, 6)
                  .padding(.vertical, 2)
                  .foregroundStyle(.secondary)
                  .background(Color.primary.opacity(0.08), in: Capsule())
              }
            }

            if !board.tags.isEmpty {
              HStack(spacing: 6) {
                ForEach(board.tags, id: \.self) { tag in
                  Text(tag)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background(Color.primary.opacity(0.07), in: Capsule())
                }
              }
            }
          }

          Spacer(minLength: 8)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)

      Menu {
        boardActionsMenuContent(board: board)
      } label: {
        Image(systemName: "ellipsis.circle")
          .font(.body)
          .foregroundStyle(.secondary)
          .frame(width: 34, height: 34)
          .contentShape(Rectangle())
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .frame(minHeight: 46)
    .background(
      highlighted
        ? Color.primary.opacity(0.11)
        : (isCurrent ? Color.primary.opacity(0.05) : Color.clear),
      in: RoundedRectangle(cornerRadius: 8, style: .continuous)
    )
    .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    .contextMenu {
      boardActionsMenuContent(board: board)
    }
  }

  @ViewBuilder
  private func boardActionsMenuContent(board: BoardSummary) -> some View {
    Button {
      session.switchToBoard(board.id)
      dismiss()
    } label: {
      Label(board.title, systemImage: "arrow.right.circle")
    }

    Button {
      activeForm = .editBoard(board)
    } label: {
      Label(copy("boards.rename_placeholder", fallback: "Rename board"), systemImage: "pencil")
    }

    Menu {
      Button {
        Task { await moveBoard(board, toFolderId: nil) }
      } label: {
        HStack {
          Text(copy("boards.root_folder", fallback: "Root (Unfiled)"))
          if board.parent_folder_id == nil {
            Image(systemName: "checkmark")
          }
        }
      }
      ForEach(session.folders) { folder in
        Button {
          Task { await moveBoard(board, toFolderId: folder.id) }
        } label: {
          HStack {
            Text(folder.name)
            if board.parent_folder_id == folder.id {
              Image(systemName: "checkmark")
            }
          }
        }
      }
    } label: {
      Label(copy("boards.move_to_folder", fallback: "Move to folder"), systemImage: "folder")
    }

    Button {
      Task { await toggleArchive(board) }
    } label: {
      Label(
        board.archived
          ? copy("boards.unarchive", fallback: "Unarchive")
          : copy("boards.archive", fallback: "Archive"),
        systemImage: board.archived ? "tray.and.arrow.up" : "archivebox"
      )
    }

    Divider()

    Button(role: .destructive) {
      pendingDelete = .board(board)
    } label: {
      Label(copy("boards.delete", fallback: "Delete"), systemImage: "trash")
    }
  }

  private func syncInitialSelection() {
    if let idx = flatBoards.firstIndex(where: { $0.id == session.activeBoardId }) {
      selectedIndex = idx
    } else {
      selectedIndex = 0
    }
  }

  private func stepSelection(delta: Int) {
    guard !flatBoards.isEmpty else { return }
    selectedIndex = BoardSwitcherModel.stepIndex(
      current: clampedSelectedIndex,
      delta: delta,
      count: flatBoards.count
    )
  }

  private func openHighlightedBoard() {
    guard activeForm == nil, pendingDelete == nil, !flatBoards.isEmpty else { return }
    let board = flatBoards[clampedSelectedIndex]
    session.switchToBoard(board.id)
    dismiss()
  }

  private func handleListKeyPress(_ press: KeyPress) -> KeyPress.Result {
    if activeForm != nil || pendingDelete != nil {
      return .ignored
    }
    if press.key == .return {
      guard !flatBoards.isEmpty else { return .ignored }
      openHighlightedBoard()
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
    if activeForm != nil || pendingDelete != nil {
      return .ignored
    }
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
      if filterFocused {
        filterFocused = false
        listFocused = true
        return .handled
      }
      dismiss()
      return .handled
    }
    return .ignored
  }

  private func moveBoard(_ board: BoardSummary, toFolderId: String?) async {
    let patch: PatchParentFolder = toFolderId.map { .folder($0) } ?? .clear
    do {
      _ = try await session.api.updateBoard(
        id: board.id,
        UpdateBoardRequest(parent_folder_id: patch)
      )
      actionError = nil
      await session.refreshWorkspaceMetadata()
    } catch {
      actionError = error.localizedDescription
    }
  }

  private func toggleArchive(_ board: BoardSummary) async {
    do {
      _ = try await session.api.updateBoard(
        id: board.id,
        UpdateBoardRequest(archived: !board.archived)
      )
      actionError = nil
      await session.refreshWorkspaceMetadata()
    } catch {
      actionError = error.localizedDescription
    }
  }

  private func deleteBoard(_ board: BoardSummary) async {
    let wasActive = (board.id == session.activeBoardId)
    do {
      _ = try await session.api.deleteBoard(id: board.id)
      actionError = nil
      if wasActive && session.activeBoardId == board.id {
        session.handleDeletedBoard(board.id)
      }
      await session.refreshWorkspaceMetadata()
    } catch {
      actionError = error.localizedDescription
    }
  }

  private func deleteFolder(_ folder: FolderSummary) async {
    do {
      _ = try await session.api.deleteFolder(id: folder.id)
      actionError = nil
      folderFilter = BoardSwitcherModel.resolveNextFolderFilter(
        current: folderFilter,
        deletedFolderId: folder.id
      )
      await session.refreshWorkspaceMetadata()
    } catch {
      actionError = error.localizedDescription
    }
  }
}

private struct SwitcherFormSheet: View {
  @Environment(\.dismiss) private var dismiss

  let mode: SwitcherFormMode
  let folders: [FolderSummary]
  let api: WorkspaceAPIClient
  let review: ReviewStore?
  let onSavedBoard: @MainActor (BoardSummary, Bool) async -> Void
  let onSavedFolder: @MainActor (FolderSummary) async -> Void

  @State private var primaryText: String
  @State private var tagsText: String
  @State private var selectedFolderId: String?
  @State private var isSubmitting = false
  @State private var errorMessage: String?

  private let initialPrimaryText: String
  private let initialTagsText: String
  private let initialSelectedFolderId: String?

  init(
    mode: SwitcherFormMode,
    folders: [FolderSummary],
    api: WorkspaceAPIClient,
    review: ReviewStore?,
    onSavedBoard: @escaping @MainActor (BoardSummary, Bool) async -> Void,
    onSavedFolder: @escaping @MainActor (FolderSummary) async -> Void
  ) {
    self.mode = mode
    self.folders = folders
    self.api = api
    self.review = review
    self.onSavedBoard = onSavedBoard
    self.onSavedFolder = onSavedFolder

    let initPrimary: String
    let initTags: String
    let initFolder: String?
    switch mode {
    case .createBoard(let defaultFolderId):
      initPrimary = ""
      initTags = ""
      initFolder = defaultFolderId
    case .editBoard(let board):
      initPrimary = board.title
      initTags = BoardSwitcherModel.formatTagsInput(board.tags)
      initFolder = board.parent_folder_id
    case .createFolder(let defaultParentId):
      initPrimary = ""
      initTags = ""
      initFolder = defaultParentId
    case .renameFolder(let folder):
      initPrimary = folder.name
      initTags = ""
      initFolder = folder.parent_folder_id
    }
    self.initialPrimaryText = initPrimary
    self.initialTagsText = initTags
    self.initialSelectedFolderId = initFolder
    _primaryText = State(initialValue: initPrimary)
    _tagsText = State(initialValue: initTags)
    _selectedFolderId = State(initialValue: initFolder)
  }

  private var hasUnsavedChanges: Bool {
    primaryText != initialPrimaryText
      || tagsText != initialTagsText
      || selectedFolderId != initialSelectedFolderId
  }

  private var trimmedPrimary: String {
    primaryText.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private var canSubmit: Bool {
    switch mode {
    case .createBoard:
      return true
    case .editBoard, .createFolder, .renameFolder:
      return !trimmedPrimary.isEmpty
    }
  }

  private func copy(_ id: String, fallback: String) -> String {
    review?.text(id: id, fallback: fallback) ?? fallback
  }

  private var sheetTitle: String {
    switch mode {
    case .createBoard:
      return copy("boards.new_board", fallback: "New board")
    case .editBoard:
      return copy("boards.rename_placeholder", fallback: "Rename board")
    case .createFolder:
      return copy("folders.new_folder", fallback: "New folder")
    case .renameFolder:
      return copy("folders.rename_placeholder", fallback: "Rename folder")
    }
  }

  private var submitTitle: String {
    switch mode {
    case .createBoard, .createFolder:
      return copy("boards.create_submit", fallback: "Create")
    case .editBoard, .renameFolder:
      return copy("boards.save", fallback: "Save")
    }
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          switch mode {
          case .createBoard:
            TextField(
              copy("boards.create_placeholder", fallback: "Board title"),
              text: $primaryText
            )
            .font(.body)
          case .editBoard:
            TextField(
              copy("boards.rename_placeholder", fallback: "Rename board"),
              text: $primaryText
            )
            .font(.body)
          case .createFolder:
            TextField(
              copy("folders.create_placeholder", fallback: "Folder name"),
              text: $primaryText
            )
            .font(.body)
          case .renameFolder:
            TextField(
              copy("folders.rename_placeholder", fallback: "Rename folder"),
              text: $primaryText
            )
            .font(.body)
          }

          if case .createBoard = mode {
            TextField(
              copy("boards.tags_placeholder", fallback: "Tags (comma separated)"),
              text: $tagsText
            )
            .font(.body)
          } else if case .editBoard = mode {
            TextField(
              copy("boards.tags_placeholder", fallback: "Tags (comma separated)"),
              text: $tagsText
            )
            .font(.body)
          }
        }

        if case .createBoard = mode {
          folderPickerSection
        } else if case .editBoard = mode {
          folderPickerSection
        } else if case .createFolder = mode {
          folderPickerSection
        }

        if let errorMessage {
          Section {
            Text(errorMessage)
              .font(.footnote)
              .foregroundStyle(.secondary)
          }
        }
      }
      .navigationTitle(sheetTitle)
      .navigationBarTitleDisplayMode(.inline)
      .interactiveDismissDisabled(hasUnsavedChanges)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(copy("boards.cancel", fallback: "Cancel")) {
            dismiss()
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(submitTitle) {
            Task { await submit() }
          }
          .disabled(isSubmitting || !canSubmit)
        }
      }
    }
  }

  private var folderPickerSection: some View {
    Section {
      Picker(copy("boards.move_to_folder", fallback: "Move to folder"), selection: $selectedFolderId) {
        Text(copy("boards.root_folder", fallback: "Root (Unfiled)"))
          .tag(String?.none)
        ForEach(folders) { folder in
          Text(folder.name)
            .tag(Optional(folder.id))
        }
      }
      .font(.body)
    }
  }

  private func submit() async {
    guard !isSubmitting else { return }
    isSubmitting = true
    errorMessage = nil
    defer { isSubmitting = false }

    do {
      switch mode {
      case .createBoard:
        let title = trimmedPrimary.isEmpty ? nil : trimmedPrimary
        let tags = BoardSwitcherModel.parseTagsInput(tagsText)
        let created = try await api.createBoard(
          CreateBoardRequest(
            title: title,
            parent_folder_id: selectedFolderId,
            tags: tags
          )
        )
        dismiss()
        await onSavedBoard(created, true)

      case .editBoard(let board):
        let nextTitle = trimmedPrimary
        let nextTags = BoardSwitcherModel.parseTagsInput(tagsText)
        let folderPatch: PatchParentFolder
        if selectedFolderId == board.parent_folder_id {
          folderPatch = .unchanged
        } else if let fid = selectedFolderId {
          folderPatch = .folder(fid)
        } else {
          folderPatch = .clear
        }
        let updated = try await api.updateBoard(
          id: board.id,
          UpdateBoardRequest(
            title: nextTitle,
            parent_folder_id: folderPatch,
            tags: nextTags
          )
        )
        await onSavedBoard(updated, false)
        dismiss()

      case .createFolder:
        let created = try await api.createFolder(
          CreateFolderRequest(
            name: trimmedPrimary,
            parent_folder_id: selectedFolderId
          )
        )
        await onSavedFolder(created)
        dismiss()

      case .renameFolder(let folder):
        let updated = try await api.updateFolder(
          id: folder.id,
          UpdateFolderRequest(name: trimmedPrimary)
        )
        await onSavedFolder(updated)
        dismiss()
      }
    } catch {
      errorMessage = error.localizedDescription
    }
  }
}
