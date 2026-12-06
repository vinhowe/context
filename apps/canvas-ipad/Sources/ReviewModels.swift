import Foundation

enum CopyStatus: String, Codable, Sendable, CaseIterable {
  case draft
  case approved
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
  var viewport: IssueViewport?
}

struct IssueAttachment: Codable, Equatable, Sendable {
  let sha: String
  let ext: String
  var caption: String?

  var fileName: String { "\(sha).\(ext)" }
}

/// Wire-compatible Codable mirror of `@context/issues` `CreateIssueOp` (`POST /issues/ops`).
struct CreateIssueOp: Codable, Equatable, Sendable {
  let opId: String
  let at: String
  let actor: String
  let device: String
  let type: String
  let issueId: String
  let title: String
  var body: String?
  let status: String
  let app: String
  let tags: [String]
  let context: IssueContext
  var attachments: [IssueAttachment]?
}

struct CopyEntry: Decodable, Equatable, Sendable {
  let status: CopyStatus
  let template: String?
  let variants: [String: String]?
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
