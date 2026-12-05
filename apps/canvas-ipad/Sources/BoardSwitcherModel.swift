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

struct BoardSwitcherQueryOutput: Equatable, Sendable {
  let groups: [BoardSwitcherGroup]
  let archivedBoards: [BoardSummary]
}

enum ListKeyNavigator {
  static func handleListKey(
    _ press: KeyPress,
    hasItems: Bool,
    step: (Int) -> Void,
    confirm: () -> Void,
    toggleArchive: (() -> Void)? = nil
  ) -> KeyPress.Result {
    if press.key == .return {
      guard hasItems else { return .ignored }
      confirm()
      return .handled
    }
    if press.modifiers.isEmpty {
      let ch = press.characters.lowercased()
      if press.key == KeyEquivalent("j") || ch == "j" {
        step(1)
        return .handled
      }
      if press.key == KeyEquivalent("k") || ch == "k" {
        step(-1)
        return .handled
      }
      if let toggleArchive, hasItems, press.key == KeyEquivalent("a") || ch == "a" {
        toggleArchive()
        return .handled
      }
    }
    return .ignored
  }

  static func handleRootKey(
    _ press: KeyPress,
    isInputFocused: Bool,
    step: (Int) -> Void,
    blurInputToList: () -> Void,
    dismiss: () -> Void
  ) -> KeyPress.Result {
    let hasCtrl = press.modifiers.contains(.control)
    if press.key == .downArrow || (hasCtrl && (press.key == KeyEquivalent("j") || press.key == KeyEquivalent("n"))) {
      step(1)
      return .handled
    }
    if press.key == .upArrow || (hasCtrl && (press.key == KeyEquivalent("k") || press.key == KeyEquivalent("p"))) {
      step(-1)
      return .handled
    }
    if press.key == .escape {
      if isInputFocused { blurInputToList() } else { dismiss() }
      return .handled
    }
    return .ignored
  }
}

enum BoardSwitcherModel {
  private struct SwitcherFilterDTO: Encodable {
    let kind: String
    let folderId: String?
  }

  private struct SwitcherQueryReqDTO: Encodable {
    let boards: [BoardSummary]
    let folders: [FolderSummary]
    let query: String
    let folderFilter: SwitcherFilterDTO
  }

  private struct SwitcherSectionDTO: Decodable {
    let kind: String
    let folder: FolderSummary?
    let boards: [BoardSummary]
  }

  private struct SwitcherQueryResDTO: Decodable {
    let sections: [SwitcherSectionDTO]
    let archivedBoards: [BoardSummary]
  }

  static func parseTagsInput(_ raw: String) -> [String] {
    CanvasClientFFI.staticCall("parse_tags_input", ["raw": raw]) ?? []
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

  static func queryBoards(
    boards: [BoardSummary],
    folders: [FolderSummary],
    query: String,
    folderFilter: BoardSwitcherFolderFilter
  ) -> BoardSwitcherQueryOutput {
    let wireFilter: SwitcherFilterDTO = switch folderFilter {
    case .all: SwitcherFilterDTO(kind: "all", folderId: nil)
    case .rootOnly: SwitcherFilterDTO(kind: "unfiled", folderId: nil)
    case .folder(let fid): SwitcherFilterDTO(kind: "folder", folderId: fid)
    }
    let req = SwitcherQueryReqDTO(
      boards: boards,
      folders: folders,
      query: query,
      folderFilter: wireFilter
    )
    guard let reqData = try? JSONEncoder().encode(req),
      let reqStr = String(data: reqData, encoding: .utf8),
      let res = CanvasClientFFI.staticCall(
        "query_board_switcher",
        ["request_json": reqStr],
        as: SwitcherQueryResDTO.self
      )
    else {
      return BoardSwitcherQueryOutput(groups: [], archivedBoards: [])
    }
    let groups: [BoardSwitcherGroup] = res.sections.compactMap { sec in
      if sec.kind == "folder", let folder = sec.folder {
        return sec.boards.isEmpty ? nil : BoardSwitcherGroup(id: folder.id, folder: folder, boards: sec.boards)
      }
      return sec.boards.isEmpty ? nil : BoardSwitcherGroup(id: "__unfiled__", folder: nil, boards: sec.boards)
    }
    return BoardSwitcherQueryOutput(groups: groups, archivedBoards: res.archivedBoards)
  }

  static func flattenBoards(
    from groups: [BoardSwitcherGroup],
    archivedBoards: [BoardSummary] = []
  ) -> [BoardSummary] {
    var out = groups.flatMap(\.boards)
    if !archivedBoards.isEmpty {
      out.append(contentsOf: archivedBoards)
    }
    return out
  }
}
