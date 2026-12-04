import Foundation

enum CopyStatus: String, Codable, Sendable, CaseIterable {
  case draft
  case approved
}

enum IssueStatus: String, Codable, Sendable, CaseIterable {
  case later
  case open
  case in_progress
  case verify
  case closed
  case dismissed
}

enum FeedbackIntent: String, Codable, Sendable, CaseIterable {
  case change
  case remove
  case move
  case style
  case note

  var label: String {
    switch self {
    case .change: "Change"
    case .remove: "Remove"
    case .move: "Move"
    case .style: "Style"
    case .note: "Note"
    }
  }
}

struct IssueViewport: Codable, Equatable, Sendable {
  let w: Int
  let h: Int
}

struct IssueContext: Codable, Equatable, Sendable {
  var device: String?
  var branch: String?
  var commit: String?
  var url: String?
  var svelteLoc: String?
  var selector: String?
  var copyId: String?
  var text: String?
  var viewport: IssueViewport?
}

struct IssueAttachment: Codable, Equatable, Sendable {
  let sha: String
  let ext: String
  var caption: String?

  var fileName: String { "\(sha).\(ext)" }
}

/// Wire-compatible Codable mirror of `@context/issues` append-only ops (`ops.jsonl` / `/issues/ops`).
struct IssueOp: Codable, Equatable, Sendable {
  let opId: String
  let at: String
  let actor: String
  let device: String
  let type: String

  var issueId: String?
  var title: String?
  var body: String?
  var status: String?
  var app: String?
  var tags: [String]?
  var addTags: [String]?
  var removeTags: [String]?
  var blockedBy: [String]?
  var parent: String?
  var from: String?
  var context: IssueContext?
  var attachments: [IssueAttachment]?
  var attachment: IssueAttachment?
  var note: String?
  var text: String?
  var commit: String?
  var kind: String?
  var targetId: String?

  var copyId: String?
  var template: String?
  var variants: [String: String]?
}

struct CopyEntry: Equatable, Sendable {
  var status: CopyStatus
  var template: String?
  var variants: [String: String]?
}

struct BuildIncludedIssue: Identifiable, Decodable, Equatable, Sendable {
  let id: String
  let title: String
  let app: String?
  let fixSha: String
}

struct BuildInfoSummary: Decodable, Equatable, Sendable {
  let sha: String
  let subject: String?
  let onMain: Bool?
  let includedVerify: [BuildIncludedIssue]
  let missingVerifyCount: Int
}

struct ProjectedIssue: Identifiable, Equatable, Sendable {
  let id: String
  var title: String
  var status: IssueStatus
  var app: String?
  var tags: [String]
  var copyId: String?
  var attachments: [IssueAttachment]
  var createdAt: String
  var updatedAt: String
  var reopenNote: String?

  var intent: FeedbackIntent {
    for tag in tags {
      if let found = FeedbackIntent(rawValue: tag) {
        return found
      }
    }
    return .note
  }
}

/// Deterministic projection matching `packages/issues/src/project.ts`.
enum ReviewProjection {
  /// Canonicalizes legacy `i-<6 hex>` issue IDs to `ctx-<6 hex>` (matching `normalizeIssueId` in `@context/issues/core`).
  static func normalizeIssueId(_ id: String) -> String {
    guard id.count == 8, id.lowercased().hasPrefix("i-") else { return id }
    let hex = id.dropFirst(2)
    guard hex.allSatisfy(\.isHexDigit) else { return id }
    return "ctx-\(hex.lowercased())"
  }

  private static func opTypeOrder(_ type: String) -> Int {
    switch type {
    case "create": 0
    case "attach": 1
    case "link", "unlink", "note": 2
    case "update": 3
    case "copy": 4
    default: 5
    }
  }

  static func project(
    ops: [IssueOp],
    baseCatalog: [String: CopyEntry]
  ) -> (issues: [ProjectedIssue], copy: [String: CopyEntry]) {
    var unique: [String: IssueOp] = [:]
    for op in ops where unique[op.opId] == nil {
      unique[op.opId] = op
    }
    let ordered = unique.values.sorted {
      if $0.at != $1.at { return $0.at < $1.at }
      let lhsOrder = opTypeOrder($0.type)
      let rhsOrder = opTypeOrder($1.type)
      if lhsOrder != rhsOrder { return lhsOrder < rhsOrder }
      return $0.opId < $1.opId
    }

    var issuesById: [String: ProjectedIssue] = [:]
    var catalog = baseCatalog

    for op in ordered {
      if op.type == "copy" {
        applyCopyOp(op, into: &catalog)
      } else if op.type == "create" {
        applyCreateOp(op, into: &issuesById)
      } else if let rawId = op.issueId {
        let issueId = normalizeIssueId(rawId)
        if var issue = issuesById[issueId] {
          applyExistingOp(op, to: &issue)
          issuesById[issueId] = issue
        }
      }
    }

    let sortedIssues = issuesById.values.sorted {
      $0.updatedAt != $1.updatedAt ? $0.updatedAt > $1.updatedAt : $0.id < $1.id
    }
    return (sortedIssues, catalog)
  }

  private static func applyCopyOp(_ op: IssueOp, into catalog: inout [String: CopyEntry]) {
    guard let copyId = op.copyId,
      let rawStatus = op.status,
      let status = CopyStatus(rawValue: rawStatus)
    else { return }
    let prev = catalog[copyId]
    var mergedVariants = prev?.variants
    if let incoming = op.variants {
      var next = mergedVariants ?? [:]
      for (k, v) in incoming { next[k] = v }
      mergedVariants = next
    }
    catalog[copyId] = CopyEntry(
      status: status,
      template: op.template ?? prev?.template,
      variants: mergedVariants
    )
  }

  private static func applyCreateOp(_ op: IssueOp, into issues: inout [String: ProjectedIssue]) {
    guard let rawId = op.issueId else { return }
    let id = normalizeIssueId(rawId)
    guard issues[id] == nil, let title = op.title else { return }
    let status = op.status.flatMap(IssueStatus.init(rawValue:)) ?? .open
    issues[id] = ProjectedIssue(
      id: id,
      title: title,
      status: status,
      app: op.app,
      tags: op.tags ?? [],
      copyId: op.context?.copyId,
      attachments: op.attachments ?? [],
      createdAt: op.at,
      updatedAt: op.at,
      reopenNote: nil
    )
  }

  private static func applyExistingOp(_ op: IssueOp, to issue: inout ProjectedIssue) {
    if op.type == "update" {
      if let title = op.title { issue.title = title }
      if let app = op.app { issue.app = app }
      if let rawStatus = op.status, let next = IssueStatus(rawValue: rawStatus) {
        let prev = issue.status
        issue.status = next
        if next == .open && (prev == .verify || prev == .closed) {
          issue.reopenNote = op.note
        } else if next == .verify || next == .closed {
          issue.reopenNote = nil
        }
      }
      issue.updatedAt = op.at
    } else if op.type == "attach", let att = op.attachment {
      if !issue.attachments.contains(where: { $0.fileName == att.fileName }) {
        issue.attachments.append(att)
      }
      issue.updatedAt = op.at
    }
  }
}

/// Zero-dependency parser for `copy/catalog.toml` mirroring `packages/dev-review/src/toml.js`.
enum CatalogTomlParser {
  static func parse(_ raw: String) -> [String: CopyEntry] {
    var catalog: [String: CopyEntry] = [:]
    var currentId: String?
    var inVariants = false

    for rawLine in raw.components(separatedBy: .newlines) {
      let line = rawLine.trimmingCharacters(in: .whitespaces)
      if line.isEmpty || line.hasPrefix("#") { continue }

      if line.hasPrefix("[entries.\"") && (line.hasSuffix("\".variants]") || line.hasSuffix(".variants\"]")) {
        let start = line.index(line.startIndex, offsetBy: 10)
        let end = line.index(line.endIndex, offsetBy: -11)
        let id = String(line[start..<end])
        currentId = id
        inVariants = true
        if catalog[id] == nil {
          catalog[id] = CopyEntry(status: .draft, template: nil, variants: [:])
        }
        continue
      }

      if line.hasPrefix("[entries.\"") && line.hasSuffix("\"]") {
        let start = line.index(line.startIndex, offsetBy: 10)
        let end = line.index(line.endIndex, offsetBy: -2)
        let id = String(line[start..<end])
        currentId = id
        inVariants = false
        if catalog[id] == nil {
          catalog[id] = CopyEntry(status: .draft, template: nil, variants: nil)
        }
        continue
      }

      guard let id = currentId, let eq = line.firstIndex(of: "=") else { continue }
      let key = line[..<eq].trimmingCharacters(in: .whitespaces)
      let rawVal = line[line.index(after: eq)...].trimmingCharacters(in: .whitespaces)
      let val = unescapeTomlString(rawVal)
      var entry = catalog[id] ?? CopyEntry(status: .draft, template: nil, variants: nil)

      if inVariants {
        var variants = entry.variants ?? [:]
        variants[key] = val
        entry.variants = variants
      } else if key == "status", let status = CopyStatus(rawValue: val) {
        entry.status = status
      } else if key == "template" {
        entry.template = val
      }
      catalog[id] = entry
    }
    return catalog
  }

  private static func unescapeTomlString(_ raw: String) -> String {
    guard raw.hasPrefix("\""), raw.hasSuffix("\""), raw.count >= 2,
      let data = raw.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(String.self, from: data)
    else { return raw }
    return decoded
  }
}
