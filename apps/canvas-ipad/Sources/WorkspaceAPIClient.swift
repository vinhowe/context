import Foundation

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

/// Three-state nullable field for JSON `PATCH` requests (`unchanged` omits key, `clear` encodes `null`, `value` encodes `T`).
enum PatchField<T: Encodable>: Encodable {
  case unchanged
  case clear
  case value(T)

  func encode(to encoder: Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .unchanged, .clear:
      try container.encodeNil()
    case .value(let wrapped):
      try container.encode(wrapped)
    }
  }
}

extension PatchField: Equatable where T: Equatable {}
extension PatchField: Sendable where T: Sendable {}

extension KeyedEncodingContainer {
  mutating func encode<T: Encodable>(_ value: PatchField<T>, forKey key: Key) throws {
    switch value {
    case .unchanged:
      break
    case .clear:
      try encodeNil(forKey: key)
    case .value(let wrapped):
      try encode(wrapped, forKey: key)
    }
  }
}

struct CreateBoardRequest: Encodable, Equatable, Sendable {
  var id: String? = nil
  var title: String? = nil
  var parent_folder_id: String? = nil
  var tags: [String] = []
}

struct UpdateBoardRequest: Encodable, Equatable, Sendable {
  var title: String? = nil
  var parent_folder_id: PatchField<String> = .unchanged
  var tags: [String]? = nil
  var archived: Bool? = nil
}

struct CreateFolderRequest: Encodable, Equatable, Sendable {
  var id: String? = nil
  var name: String
  var parent_folder_id: String? = nil
  var sort_order: Int = 0
}

struct UpdateFolderRequest: Encodable, Equatable, Sendable {
  var name: String? = nil
  var parent_folder_id: PatchField<String> = .unchanged
  var sort_order: Int? = nil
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
