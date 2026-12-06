import CoreGraphics
import Foundation
import UIKit

private struct FaviconApiResponse: Decodable {
  let host: String
  let sha256: String?
  let mime: String?
}

private struct ResolvedFavicon: Sendable {
  let sha256: String
  let mime: String
}

/// Session-scoped site-direct favicon cache fetching `GET /api/favicon?host=<host>` once per host.
actor CanvasFaviconLoader {
  static let shared = CanvasFaviconLoader()

  private var resolved: [String: ResolvedFavicon?] = [:]
  private var inFlight: Set<String> = []

  func cached(for host: String) -> (found: Bool, value: ResolvedFavicon?) {
    if let entry = resolved[host] {
      return (true, entry)
    }
    return (false, nil)
  }

  func fetchIfNeeded(host: String) async -> ResolvedFavicon? {
    if let entry = resolved[host] { return entry }
    if inFlight.contains(host) { return nil }
    inFlight.insert(host)
    defer { inFlight.remove(host) }

    let base = CanvasSyncClient.httpBaseString().trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard let encoded = host.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
      let url = URL(string: "\(base)/api/favicon?host=\(encoded)")
    else {
      resolved[host] = nil
      return nil
    }
    do {
      let (data, resp) = try await URLSession.shared.data(from: url)
      guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
        let decoded = try? JSONDecoder().decode(FaviconApiResponse.self, from: data),
        let sha = decoded.sha256, sha.count == 64,
        let mime = decoded.mime
      else {
        resolved[host] = nil
        return nil
      }
      let entry = ResolvedFavicon(sha256: sha, mime: mime)
      resolved[host] = entry
      return entry
    } catch {
      return nil
    }
  }
}

/// Clickable resting Markdown links and inline site-favicon hydration on `CanvasEngineBridge`.
@MainActor
private var pendingLinkTapDownByBridge: [ObjectIdentifier: CGPoint] = [:]

@MainActor
extension CanvasEngineBridge {
  func recordPointerDownForLinkTap(x: Double, y: Double, mods: UInt8, forcePan: Bool) {
    let key = ObjectIdentifier(self)
    if toolMode == .select && mods == 0 && !forcePan {
      pendingLinkTapDownByBridge[key] = CGPoint(x: x, y: y)
    } else {
      pendingLinkTapDownByBridge.removeValue(forKey: key)
    }
  }

  func clearPendingLinkTap() {
    pendingLinkTapDownByBridge.removeValue(forKey: ObjectIdentifier(self))
  }

  func openExternalLinkIfCleanTap(x: Double, y: Double) {
    let key = ObjectIdentifier(self)
    guard let start = pendingLinkTapDownByBridge.removeValue(forKey: key) else { return }
    guard hypot(x - start.x, y - start.y) <= 6.0 else { return }
    _ = openExternalLinkIfHit(x: x, y: y)
  }

  func hitTestLinkAt(x: Double, y: Double) -> String? {
    guard let ffi else { return nil }
    return ffi.call("hit_test_link_at", ["screen_x": x, "screen_y": y], as: String.self)
  }

  func openExternalLinkIfHit(x: Double, y: Double) -> Bool {
    guard let raw = hitTestLinkAt(x: x, y: y),
      raw.hasPrefix("https://") || raw.hasPrefix("http://"),
      let url = URL(string: raw)
    else {
      return false
    }
    UIApplication.shared.open(url)
    return true
  }

  func hydrateVisibleLinkFavicons() {
    guard let ffi, lastViewportW > 0, lastViewportH > 0 else { return }
    let hosts =
      ffi.call(
        "visible_link_hosts",
        ["viewport_w": lastViewportW, "viewport_h": lastViewportH],
        as: [String].self
      ) ?? []
    guard !hosts.isEmpty else { return }
    Task { [weak self] in
      for host in hosts {
        let entry = await CanvasFaviconLoader.shared.fetchIfNeeded(host: host)
        guard let self, let entry, let ffi = self.ffi else { continue }
        let changed =
          ffi.call(
            "register_favicon",
            ["host": host, "sha256": entry.sha256, "mime": entry.mime],
            as: Bool.self
          ) ?? false
        if changed {
          self.onNeedsRedraw?()
        }
      }
    }
  }
}
