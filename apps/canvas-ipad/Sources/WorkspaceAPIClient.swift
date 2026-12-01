import Foundation

/// Mirror of `canvas-server` `BoardSummary` JSON returned by `/api/boards*`.
struct BoardSummary: Codable, Identifiable, Equatable, Hashable, Sendable {
  let id: String
  let title: String
  let parent_folder_id: String?
  let tags: [String]
  let archived: Bool
  let server_seq: Int
  let node_count: Int
  let created_at_ms: Int64
  let updated_at_ms: Int64
}

/// Mirror of `canvas-server` `FolderSummary` JSON returned by `/api/folders*`.
struct FolderSummary: Codable, Identifiable, Equatable, Hashable, Sendable {
  let id: String
  let name: String
  let parent_folder_id: String?
  let sort_order: Int
  let board_count: Int
  let created_at_ms: Int64
  let updated_at_ms: Int64
}

/// Mirror of `canvas-server` `BoardSearchHit` JSON returned by `/api/search`.
struct BoardSearchHit: Codable, Identifiable, Equatable, Hashable, Sendable {
  let board_id: String
  let board_title: String
  let parent_folder_id: String?
  let tags: [String]
  let archived: Bool
  let snippet: String
  let rank: Double

  var id: String { board_id }
}

/// Mirror of `canvas-server` `DeleteResponse` JSON returned by `DELETE /api/boards/{id}` and `DELETE /api/folders/{id}`.
struct DeleteResult: Codable, Equatable, Sendable {
  let ok: Bool
  let deleted_id: String
}

/// Mirror of `canvas-server` `ApiErrorBody`.
struct ApiErrorBody: Codable, Equatable, Sendable {
  let error: String
}

enum WorkspaceAPIError: LocalizedError, Equatable, Sendable {
  case invalidURL
  case http(status: Int, message: String)
  case invalidResponse

  var errorDescription: String? {
    switch self {
    case .invalidURL:
      return "Invalid server URL"
    case .http(let status, let message):
      return message.isEmpty ? "HTTP \(status)" : message
    case .invalidResponse:
      return "Unexpected server response"
    }
  }
}

/// Three-state nullable string field for JSON `PATCH` requests (`omitted`, explicit `null`, or `"id"`).
enum PatchParentFolder: Equatable, Sendable {
  case unchanged
  case clear
  case folder(String)
}

struct CreateBoardRequest: Encodable, Equatable, Sendable {
  var id: String?
  var title: String?
  var parent_folder_id: String?
  var tags: [String]

  init(
    id: String? = nil,
    title: String? = nil,
    parent_folder_id: String? = nil,
    tags: [String] = []
  ) {
    self.id = id
    self.title = title
    self.parent_folder_id = parent_folder_id
    self.tags = tags
  }
}

struct UpdateBoardRequest: Encodable, Equatable, Sendable {
  var title: String?
  var parent_folder_id: PatchParentFolder
  var tags: [String]?
  var archived: Bool?

  init(
    title: String? = nil,
    parent_folder_id: PatchParentFolder = .unchanged,
    tags: [String]? = nil,
    archived: Bool? = nil
  ) {
    self.title = title
    self.parent_folder_id = parent_folder_id
    self.tags = tags
    self.archived = archived
  }

  private enum CodingKeys: String, CodingKey {
    case title
    case parent_folder_id
    case tags
    case archived
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encodeIfPresent(title, forKey: .title)
    switch parent_folder_id {
    case .unchanged:
      break
    case .clear:
      try container.encodeNil(forKey: .parent_folder_id)
    case .folder(let id):
      try container.encode(id, forKey: .parent_folder_id)
    }
    try container.encodeIfPresent(tags, forKey: .tags)
    try container.encodeIfPresent(archived, forKey: .archived)
  }
}

struct CreateFolderRequest: Encodable, Equatable, Sendable {
  var id: String?
  var name: String
  var parent_folder_id: String?
  var sort_order: Int

  init(
    id: String? = nil,
    name: String,
    parent_folder_id: String? = nil,
    sort_order: Int = 0
  ) {
    self.id = id
    self.name = name
    self.parent_folder_id = parent_folder_id
    self.sort_order = sort_order
  }
}

struct UpdateFolderRequest: Encodable, Equatable, Sendable {
  var name: String?
  var parent_folder_id: PatchParentFolder
  var sort_order: Int?

  init(
    name: String? = nil,
    parent_folder_id: PatchParentFolder = .unchanged,
    sort_order: Int? = nil
  ) {
    self.name = name
    self.parent_folder_id = parent_folder_id
    self.sort_order = sort_order
  }

  private enum CodingKeys: String, CodingKey {
    case name
    case parent_folder_id
    case sort_order
  }

  func encode(to encoder: Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encodeIfPresent(name, forKey: .name)
    switch parent_folder_id {
    case .unchanged:
      break
    case .clear:
      try container.encodeNil(forKey: .parent_folder_id)
    case .folder(let id):
      try container.encode(id, forKey: .parent_folder_id)
    }
    try container.encodeIfPresent(sort_order, forKey: .sort_order)
  }
}

private struct BoardsResponse: Decodable, Sendable {
  let boards: [BoardSummary]
}

private struct BoardResponse: Decodable, Sendable {
  let board: BoardSummary
}

private struct FoldersResponse: Decodable, Sendable {
  let folders: [FolderSummary]
}

private struct FolderResponse: Decodable, Sendable {
  let folder: FolderSummary
}

private struct SearchResponse: Decodable, Sendable {
  let query: String
  let results: [BoardSearchHit]
}

private struct UndoAgentTurnRequest: Encodable, Sendable {
  let agent_turn: String
}

private struct UndoAgentTurnResponse: Decodable, Sendable {
  let board_id: String
  let agent_turn: String
  let server_seq: UInt64
}

/// Typed `Sendable` HTTP client for `canvas-server` workspace, folder, board, and FTS5 search APIs.
struct WorkspaceAPIClient: Sendable {
  private let session: URLSession
  private let baseURLOverride: String?

  init(session: URLSession = .shared, baseURLOverride: String? = nil) {
    self.session = session
    self.baseURLOverride = baseURLOverride
  }

  func listBoards(
    folderId: String? = nil,
    tag: String? = nil,
    includeArchived: Bool = false
  ) async throws -> [BoardSummary] {
    var queryItems: [URLQueryItem] = []
    if let folderId {
      queryItems.append(URLQueryItem(name: "folder_id", value: folderId))
    }
    if let tag, !tag.isEmpty {
      queryItems.append(URLQueryItem(name: "tag", value: tag))
    }
    if includeArchived {
      queryItems.append(URLQueryItem(name: "include_archived", value: "true"))
    }
    let resp: BoardsResponse = try await requestJSON(
      method: "GET",
      path: "/api/boards",
      queryItems: queryItems
    )
    return resp.boards
  }

  func getBoard(id: String) async throws -> BoardSummary {
    let encoded = Self.encodePathSegment(id)
    let resp: BoardResponse = try await requestJSON(
      method: "GET",
      path: "/api/boards/\(encoded)"
    )
    return resp.board
  }

  func createBoard(_ body: CreateBoardRequest) async throws -> BoardSummary {
    let resp: BoardResponse = try await requestJSON(
      method: "POST",
      path: "/api/boards",
      body: body
    )
    return resp.board
  }

  func updateBoard(id: String, _ body: UpdateBoardRequest) async throws -> BoardSummary {
    let encoded = Self.encodePathSegment(id)
    let resp: BoardResponse = try await requestJSON(
      method: "PATCH",
      path: "/api/boards/\(encoded)",
      body: body
    )
    return resp.board
  }

  func deleteBoard(id: String) async throws -> DeleteResult {
    let encoded = Self.encodePathSegment(id)
    return try await requestJSON(
      method: "DELETE",
      path: "/api/boards/\(encoded)"
    )
  }

  func listFolders() async throws -> [FolderSummary] {
    let resp: FoldersResponse = try await requestJSON(
      method: "GET",
      path: "/api/folders"
    )
    return resp.folders
  }

  func createFolder(_ body: CreateFolderRequest) async throws -> FolderSummary {
    let resp: FolderResponse = try await requestJSON(
      method: "POST",
      path: "/api/folders",
      body: body
    )
    return resp.folder
  }

  func updateFolder(id: String, _ body: UpdateFolderRequest) async throws -> FolderSummary {
    let encoded = Self.encodePathSegment(id)
    let resp: FolderResponse = try await requestJSON(
      method: "PATCH",
      path: "/api/folders/\(encoded)",
      body: body
    )
    return resp.folder
  }

  func deleteFolder(id: String) async throws -> DeleteResult {
    let encoded = Self.encodePathSegment(id)
    return try await requestJSON(
      method: "DELETE",
      path: "/api/folders/\(encoded)"
    )
  }

  func undoAgentTurn(boardId: String, agentTurn: String) async throws -> UInt64 {
    let encoded = Self.encodePathSegment(boardId)
    let resp: UndoAgentTurnResponse = try await requestJSON(
      method: "POST",
      path: "/api/boards/\(encoded)/undo-agent-turn",
      body: UndoAgentTurnRequest(agent_turn: agentTurn)
    )
    return resp.server_seq
  }

  func searchWorkspace(
    query: String,
    limit: Int = 20,
    includeArchived: Bool = false,
    folderId: String? = nil
  ) async throws -> [BoardSearchHit] {
    let clampedLimit = max(1, min(100, limit))
    var queryItems: [URLQueryItem] = [
      URLQueryItem(name: "q", value: query),
      URLQueryItem(name: "limit", value: String(clampedLimit)),
      URLQueryItem(name: "include_archived", value: includeArchived ? "true" : "false"),
    ]
    if let folderId {
      queryItems.append(URLQueryItem(name: "folder_id", value: folderId))
    }
    let resp: SearchResponse = try await requestJSON(
      method: "GET",
      path: "/api/search",
      queryItems: queryItems
    )
    return resp.results
  }

  private func buildURL(path: String, queryItems: [URLQueryItem]) throws -> URL {
    let base = (baseURLOverride ?? CanvasSyncClient.httpBaseString())
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard !base.isEmpty, var components = URLComponents(string: "\(base)\(path)") else {
      throw WorkspaceAPIError.invalidURL
    }
    if !queryItems.isEmpty {
      components.queryItems = queryItems
    }
    guard let url = components.url else {
      throw WorkspaceAPIError.invalidURL
    }
    return url
  }

  private static func encodePathSegment(_ raw: String) -> String {
    var allowed = CharacterSet.urlPathAllowed
    allowed.remove(charactersIn: "/")
    return raw.addingPercentEncoding(withAllowedCharacters: allowed) ?? raw
  }

  private func requestJSON<Response: Decodable>(
    method: String,
    path: String,
    queryItems: [URLQueryItem] = []
  ) async throws -> Response {
    try await performRequest(method: method, path: path, queryItems: queryItems, bodyData: nil)
  }

  private func requestJSON<RequestBody: Encodable, Response: Decodable>(
    method: String,
    path: String,
    queryItems: [URLQueryItem] = [],
    body: RequestBody
  ) async throws -> Response {
    let bodyData = try JSONEncoder().encode(body)
    return try await performRequest(
      method: method,
      path: path,
      queryItems: queryItems,
      bodyData: bodyData
    )
  }

  private func performRequest<Response: Decodable>(
    method: String,
    path: String,
    queryItems: [URLQueryItem],
    bodyData: Data?
  ) async throws -> Response {
    let url = try buildURL(path: path, queryItems: queryItems)
    var request = URLRequest(url: url)
    request.httpMethod = method
    request.cachePolicy = .reloadIgnoringLocalCacheData
    request.timeoutInterval = 8.0
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if let bodyData {
      request.httpBody = bodyData
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }

    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse else {
      throw WorkspaceAPIError.invalidResponse
    }
    guard (200..<300).contains(http.statusCode) else {
      let decodedError = (try? JSONDecoder().decode(ApiErrorBody.self, from: data))?.error
      let fallback = HTTPURLResponse.localizedString(forStatusCode: http.statusCode)
      throw WorkspaceAPIError.http(status: http.statusCode, message: decodedError ?? fallback)
    }
    return try JSONDecoder().decode(Response.self, from: data)
  }
}
