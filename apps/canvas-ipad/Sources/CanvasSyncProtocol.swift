import Foundation

extension ScreenPeerPresence {
  var clientKindIcon: ContextIconName {
    let resolved = client_kind.isEmpty ? (is_agent ? "agent" : "web") : client_kind
    switch resolved {
    case "ipad": return .tablet
    case "desktop": return .laptop
    case "agent": return .cpu
    case "guest": return .user
    default: return .globe
    }
  }
}

enum CanvasSyncStatus: Equatable, Sendable {
  case offline
  case online
}

/// Pure wire-protocol helpers shared by `CanvasSyncClient` (delegates to canonical Rust `canvas-client`).
enum CanvasSyncProtocol {
  static let expiredCloseCode = 4001
  static let revokedCloseCode = 4003
  static let boardDeletedCloseCode = 4004

  static func isTerminalAuthCloseCode(_ code: Int) -> Bool {
    guard code >= 0, let u32 = UInt32(exactly: code) else { return false }
    let disposition = CanvasClientFFI.classifySyncCloseCode(u32)
    return disposition == 1 || disposition == 2
  }

  static func isTerminalAuthHTTPStatus(_ status: Int) -> Bool {
    guard status >= 0, let u32 = UInt32(exactly: status) else { return false }
    let disposition = CanvasClientFFI.classifySyncHttpStatus(u32)
    return disposition == 1 || disposition == 2
  }

  static func normalizeWSBase(_ raw: String) -> String {
    CanvasClientFFI.normalizeWsBase(raw)
  }

  static func normalizeHTTPBase(_ raw: String) -> String {
    CanvasClientFFI.normalizeHttpBase(raw)
  }

  static func looksLikeSyncEnvelope(_ text: String) -> Bool {
    CanvasClientFFI.looksLikeSyncEnvelope(text)
  }

  /// Extract non-empty board title from a server `{"type":"board_meta","title":"..."}` broadcast.
  static func extractBoardMetaTitle(_ raw: String) -> String? {
    CanvasClientFFI.extractBoardMetaTitle(raw)
  }
}
