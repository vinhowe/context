import Foundation
import SwiftUI

enum CanvasCommentFilterMode: String, CaseIterable, Sendable {
  case open
  case resolved
  case all
}

enum CanvasCommentAnchor: Codable, Equatable, Sendable {
  case world(x: Double, y: Double)
  case node(nodeId: String, u: Double, v: Double)

  enum CodingKeys: String, CodingKey {
    case kind, x, y, node_id, u, v
  }

  init(from decoder: Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let kind = try container.decode(String.self, forKey: .kind)
    if kind == "node" {
      self = .node(
        nodeId: try container.decode(String.self, forKey: .node_id),
        u: try container.decode(Double.self, forKey: .u),
        v: try container.decode(Double.self, forKey: .v)
      )
    } else {
      self = .world(
        x: try container.decode(Double.self, forKey: .x),
        y: try container.decode(Double.self, forKey: .y)
      )
    }
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    switch self {
    case let .world(x, y):
      try container.encode("world", forKey: .kind)
      try container.encode(x, forKey: .x)
      try container.encode(y, forKey: .y)
    case let .node(nodeId, u, v):
      try container.encode("node", forKey: .kind)
      try container.encode(nodeId, forKey: .node_id)
      try container.encode(u, forKey: .u)
      try container.encode(v, forKey: .v)
    }
  }

  var boundNodeId: String? {
    if case let .node(nodeId, _, _) = self { return nodeId }
    return nil
  }
}

struct CanvasCommentReaction: Codable, Equatable, Hashable, Sendable {
  let emoji: String
  let count: Int
  let reacted_by_me: Bool
}

struct CanvasCommentMessage: Codable, Equatable, Identifiable, Sendable {
  let id: String
  let author_id: String
  let author_name: String
  let author_hue: Float
  let body: String
  let created_at_ms: Int64
  let edited_at_ms: Int64?
  let is_mine: Bool
  let reactions: [CanvasCommentReaction]
}

struct CanvasCommentThread: Codable, Equatable, Identifiable, Sendable {
  let node_id: String
  let anchor: CanvasCommentAnchor
  let world_x: Double
  let world_y: Double
  let screen_x: Double
  let screen_y: Double
  let resolved: Bool
  let resolved_by: String?
  let resolved_at_ms: Int64?
  let created_at_ms: Int64
  let updated_at_ms: Int64
  let reply_count: Int
  let messages: [CanvasCommentMessage]

  var id: String { node_id }
}

struct CanvasCommentPinCluster: Codable, Equatable, Identifiable, Sendable {
  let id: String
  let thread_ids: [String]
  let count: Int
  let screen_x: Double
  let screen_y: Double
  let world_x: Double
  let world_y: Double
  let author_name: String
  let author_hue: Float
  let preview: String
  let created_at_ms: Int64
  let reply_count: Int
  let resolved: Bool
  let anchor_node_id: String?
}

struct CanvasCommentOverlay: Codable, Equatable, Sendable {
  let comments_visible: Bool
  let open_count: Int
  let resolved_count: Int
  let clusters: [CanvasCommentPinCluster]

  static let empty = CanvasCommentOverlay(
    comments_visible: true,
    open_count: 0,
    resolved_count: 0,
    clusters: []
  )
}

struct CanvasCommentAnchorPreview: Codable, Equatable, Sendable {
  let kind: String
  let node_id: String?
  let u: Double?
  let v: Double?
  let world_x: Double
  let world_y: Double
  let screen_x: Double
  let screen_y: Double

  var boundNodeId: String? {
    kind == "node" ? node_id : nil
  }
}

struct DraftCommentPinState: Equatable, Sendable {
  let id: UUID
  let worldX: Double
  let worldY: Double
  let screenX: Double
  let screenY: Double
  let anchoredNodeId: String?
  let anchorU: Double?
  let anchorV: Double?
}

enum CanvasCommentFormatting {
  static let quickReactions: [String] = ["👍", "❤️", "🎉", "👀", "🔥", "✅"]

  static func authorInitials(_ name: String) -> String {
    let words: [String] = name
      .split(whereSeparator: { $0.isWhitespace })
      .compactMap { part in
        let cleaned = part.drop(while: { !($0.isLetter || $0.isNumber) })
        return cleaned.isEmpty ? nil : String(cleaned)
      }
    guard let firstWord = words.first, let firstChar = firstWord.first else { return "?" }
    let secondChar: Character? =
      words.count > 1 ? words.last?.first : firstWord.dropFirst().first
    return String([firstChar] + (secondChar.map { [$0] } ?? [])).uppercased()
  }

  static func authorColor(hue: Float) -> Color {
    OklchColor(l: 0.55, c: 0.145, h: hue, a: 1.0).swiftUIColor
  }

  static func relativeTime(
    timestampMs: Int64,
    nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000.0),
    justNowLabel: String = "Just now"
  ) -> String {
    guard timestampMs > 0 else { return justNowLabel }
    let diffSec = max(0, (nowMs - timestampMs) / 1000)
    if diffSec < 45 { return justNowLabel }
    let mins = diffSec / 60
    if mins < 60 { return "\(mins)m" }
    let hours = mins / 60
    if hours < 24 { return "\(hours)h" }
    let days = hours / 24
    if days < 14 { return "\(days)d" }
    let date = Date(timeIntervalSince1970: Double(timestampMs) / 1000.0)
    return date.formatted(.dateTime.month(.abbreviated).day())
  }

  static func filterThreads(
    _ threads: [CanvasCommentThread],
    filter: CanvasCommentFilterMode,
    query: String
  ) -> [CanvasCommentThread] {
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return threads.filter { thread in
      switch filter {
      case .open where thread.resolved: return false
      case .resolved where !thread.resolved: return false
      default: break
      }
      guard !needle.isEmpty else { return true }
      return thread.messages.contains {
        $0.body.lowercased().contains(needle) || $0.author_name.lowercased().contains(needle)
      }
    }
  }

  static func popoverOrigin(
    anchor: CGPoint,
    viewport: CGSize,
    size: CGSize
  ) -> CGPoint {
    let margin: CGFloat = 12
    let rightGap: CGFloat = 62
    let leftGap: CGFloat = 14
    let topClearance: CGFloat = 68
    let vw = max(320, viewport.width)
    let vh = max(240, viewport.height)
    let w = min(size.width, vw - margin * 2)
    let h = min(size.height, vh - topClearance - margin)

    let rightX = anchor.x + rightGap
    let leftX = anchor.x - leftGap - w
    let rawLeft = (rightX + w <= vw - margin || leftX < margin) ? rightX : leftX
    let left = min(max(margin, rawLeft), max(margin, vw - w - margin))
    let maxTop = max(topClearance, vh - h - margin)
    let top = min(max(topClearance, anchor.y - 36), maxTop)
    return CGPoint(x: left, y: top)
  }
}

extension CanvasEngineBridge {
  private static func nowUnixMs() -> Double {
    (Date().timeIntervalSince1970 * 1000.0).rounded()
  }

  var showResolvedCommentPins: Bool {
    isCommentsDrawerOpen && (commentsFilter == .resolved || commentsFilter == .all)
  }

  var hasOpenCommentPopover: Bool {
    draftCommentPin != nil || activeCommentId != nil
  }

  func refreshCommentsIfNeeded(overlayFlags: UInt32, viewportW: Double, viewportH: Double) {
    guard let ffi else { return }
    if let draft = draftCommentPin {
      var draftArgs: [String: Any] = [
        "world_x": draft.worldX,
        "world_y": draft.worldY,
      ]
      if let nodeId = draft.anchoredNodeId, let u = draft.anchorU, let v = draft.anchorV {
        draftArgs["node_id"] = nodeId
        draftArgs["u"] = u
        draftArgs["v"] = v
      }
      if let projected = ffi.call(
        "project_comment_anchor",
        draftArgs,
        as: CanvasCommentAnchorPreview.self
      ),
        abs(projected.screen_x - draft.screenX) > 0.25
          || abs(projected.screen_y - draft.screenY) > 0.25
          || abs(projected.world_x - draft.worldX) > 0.25
          || abs(projected.world_y - draft.worldY) > 0.25
      {
        draftCommentPin = DraftCommentPinState(
          id: draft.id,
          worldX: projected.world_x,
          worldY: projected.world_y,
          screenX: projected.screen_x,
          screenY: projected.screen_y,
          anchoredNodeId: draft.anchoredNodeId,
          anchorU: draft.anchorU,
          anchorV: draft.anchorV
        )
      }
    }
    if (overlayFlags & 8) == 0 {
      if commentOverlay != .empty {
        commentOverlay = .empty
      }
      if activeCommentId != nil {
        activeCommentId = nil
        activeCommentThread = nil
      }
      if !commentThreads.isEmpty {
        commentThreads = []
      }
      return
    }
    var args: [String: Any] = [
      "viewport_w": viewportW,
      "viewport_h": viewportH,
      "show_resolved": showResolvedCommentPins,
    ]
    if let activeCommentId {
      args["active_node_id"] = activeCommentId
    }
    let next = ffi.call("visible_comments", args, as: CanvasCommentOverlay.self) ?? .empty
    if next != commentOverlay {
      commentOverlay = next
    }
    if let activeId = activeCommentId {
      let thread = ffi.call("comment_thread", ["node_id": activeId], as: CanvasCommentThread.self)
      if thread != activeCommentThread {
        activeCommentThread = thread
      }
      if thread == nil {
        activeCommentId = nil
      }
    }
  }

  func refreshAllComments() {
    guard let ffi else { return }
    let w = lastViewportW > 0 ? lastViewportW : 1024
    let h = lastViewportH > 0 ? lastViewportH : 768
    refreshCommentsIfNeeded(overlayFlags: ffi.frameOverlayFlags(), viewportW: w, viewportH: h)
    if isCommentsDrawerOpen {
      commentThreads = ffi.call("list_comments", ["filter": "all"], as: [CanvasCommentThread].self) ?? []
    }
  }

  func toggleCommentsDrawer(_ open: Bool? = nil) {
    let next = open ?? !isCommentsDrawerOpen
    isCommentsDrawerOpen = next
    refreshAllComments()
  }

  func setCommentsFilter(_ filter: CanvasCommentFilterMode) {
    commentsFilter = filter
    refreshAllComments()
  }

  func openDraftComment(atX x: Double, y: Double) {
    guard !isReadOnly, let ffi else { return }
    guard
      let preview = ffi.call(
        "preview_comment_anchor",
        ["screen_x": x, "screen_y": y],
        as: CanvasCommentAnchorPreview.self
      )
    else { return }
    activeCommentId = nil
    activeCommentThread = nil
    draftCommentPin = DraftCommentPinState(
      id: UUID(),
      worldX: preview.world_x,
      worldY: preview.world_y,
      screenX: preview.screen_x,
      screenY: preview.screen_y,
      anchoredNodeId: preview.boundNodeId,
      anchorU: preview.u,
      anchorV: preview.v
    )
  }

  @discardableResult
  func createCommentFromDraft(body: String) -> String? {
    guard !isReadOnly, let draft = draftCommentPin, let ffi else { return nil }
    let created = ffi.call(
      "create_comment_at",
      [
        "world_x": draft.worldX,
        "world_y": draft.worldY,
        "body": body,
        "now_ms": Self.nowUnixMs(),
      ],
      as: String.self
    )
    draftCommentPin = nil
    if let created {
      activeCommentId = created
      commitMutation([.semantic, .sync, .redraw])
      refreshAllComments()
    }
    return created
  }

  @discardableResult
  func createComment(atX x: Double, y: Double, body: String) -> String? {
    guard !isReadOnly, let ffi else { return nil }
    let created = ffi.call(
      "create_comment_at",
      [
        "screen_x": x,
        "screen_y": y,
        "body": body,
        "now_ms": Self.nowUnixMs(),
      ],
      as: String.self
    )
    if created != nil {
      commitMutation([.semantic, .sync, .redraw])
      refreshAllComments()
    }
    return created
  }

  func openCommentThread(nodeId: String, focusCamera: Bool = false) {
    guard let ffi else { return }
    draftCommentPin = nil
    if focusCamera {
      let w = lastViewportW > 0 ? lastViewportW : 1024
      let h = lastViewportH > 0 ? lastViewportH : 768
      _ = ffi.call("focus_comment", ["node_id": nodeId, "viewport_w": w, "viewport_h": h], as: Bool.self)
      onNeedsRedraw?()
    }
    activeCommentId = nodeId
    activeCommentThread = ffi.call("comment_thread", ["node_id": nodeId], as: CanvasCommentThread.self)
    refreshAllComments()
  }

  func selectCommentCluster(_ cluster: CanvasCommentPinCluster) {
    guard let ffi else { return }
    if cluster.count > 1 && lastCameraZoom < 2.0 {
      ffi.zoom(anchorX: cluster.screen_x, anchorY: cluster.screen_y, factor: 1.85)
      onNeedsRedraw?()
      refreshAllComments()
      return
    }
    openCommentThread(nodeId: cluster.id, focusCamera: false)
  }

  func closeCommentPopover() {
    draftCommentPin = nil
    activeCommentId = nil
    activeCommentThread = nil
    refreshAllComments()
  }

  @discardableResult
  func replyComment(nodeId: String, body: String) -> String? {
    guard !isReadOnly, let ffi else { return nil }
    let msgId = ffi.call(
      "reply_comment",
      ["node_id": nodeId, "body": body, "now_ms": Self.nowUnixMs()],
      as: String.self
    )
    if msgId != nil {
      commitMutation([.semantic, .sync, .redraw])
      refreshAllComments()
    }
    return msgId
  }

  @discardableResult
  func editCommentMessage(nodeId: String, messageId: String, body: String) -> Bool {
    guard !isReadOnly, let ffi else { return false }
    let ok =
      ffi.call(
        "edit_comment_message",
        [
          "node_id": nodeId,
          "message_id": messageId,
          "body": body,
          "now_ms": Self.nowUnixMs(),
        ],
        as: Bool.self
      ) ?? false
    if ok {
      commitMutation([.semantic, .sync, .redraw])
      refreshAllComments()
    }
    return ok
  }

  @discardableResult
  func deleteCommentMessage(nodeId: String, messageId: String) -> Bool {
    guard !isReadOnly, let ffi else { return false }
    let ok =
      ffi.call(
        "delete_comment_message",
        ["node_id": nodeId, "message_id": messageId],
        as: Bool.self
      ) ?? false
    if ok {
      commitMutation([.semantic, .sync, .redraw])
      refreshAllComments()
    }
    return ok
  }

  @discardableResult
  func deleteCommentThread(nodeId: String) -> Bool {
    guard !isReadOnly, let ffi else { return false }
    let ok = ffi.call("delete_comment_thread", ["node_id": nodeId], as: Bool.self) ?? false
    if ok {
      if activeCommentId == nodeId {
        activeCommentId = nil
        activeCommentThread = nil
      }
      commitMutation([.semantic, .sync, .redraw])
      refreshAllComments()
    }
    return ok
  }

  @discardableResult
  func toggleCommentReaction(nodeId: String, messageId: String, emoji: String) -> Bool {
    guard !isReadOnly, let ffi else { return false }
    let ok =
      ffi.call(
        "toggle_comment_reaction",
        ["node_id": nodeId, "message_id": messageId, "emoji": emoji],
        as: Bool.self
      ) ?? false
    if ok {
      commitMutation([.semantic, .sync, .redraw])
      refreshAllComments()
    }
    return ok
  }

  @discardableResult
  func setCommentResolved(nodeId: String, resolved: Bool) -> Bool {
    guard !isReadOnly, let ffi else { return false }
    let ok =
      ffi.call(
        "set_comment_resolved",
        ["node_id": nodeId, "resolved": resolved, "now_ms": Self.nowUnixMs()],
        as: Bool.self
      ) ?? false
    if ok {
      commitMutation([.semantic, .sync, .redraw])
      refreshAllComments()
    }
    return ok
  }

  @discardableResult
  func moveCommentAnchor(nodeId: String, x: Double, y: Double) -> Bool {
    guard !isReadOnly, let ffi else { return false }
    let ok =
      ffi.call(
        "move_comment_anchor",
        ["node_id": nodeId, "screen_x": x, "screen_y": y],
        as: Bool.self
      ) ?? false
    if ok {
      commitMutation([.semantic, .sync, .redraw])
      refreshAllComments()
    }
    return ok
  }

  func navigateCommentThread(direction: Int) {
    guard let ffi else { return }
    let filterKey = commentsFilter == .resolved ? "resolved" : "open"
    let primary = ffi.call("list_comments", ["filter": filterKey], as: [CanvasCommentThread].self) ?? []
    let pool =
      primary.isEmpty
      ? (ffi.call("list_comments", ["filter": "all"], as: [CanvasCommentThread].self) ?? [])
      : primary
    guard pool.count > 1 else { return }
    let currentIdx = activeCommentId.flatMap { id in pool.firstIndex { $0.node_id == id } } ?? -1
    let nextIdx = currentIdx < 0 ? 0 : (currentIdx + direction + pool.count) % pool.count
    openCommentThread(nodeId: pool[nextIdx].node_id, focusCamera: true)
  }
}
