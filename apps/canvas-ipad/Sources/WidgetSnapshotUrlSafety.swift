import Foundation

/// Shared validation for widget snapshot data URLs (parity with `canvas-schema` and Web `isSafeImageDataUrl`).
enum WidgetSnapshotUrlSafety {
  static let maxSnapshotBytes = 512 * 1024

  private static func hexNibble(_ byte: UInt8) -> UInt8? {
    switch byte {
    case 0x30...0x39: return byte - 0x30
    case 0x61...0x66: return byte - 0x61 + 10
    case 0x41...0x46: return byte - 0x41 + 10
    default: return nil
    }
  }

  private static func percentDecodeLossy(_ input: String) -> String {
    let bytes = Array(input.utf8)
    var out: [UInt8] = []
    out.reserveCapacity(bytes.count)
    var idx = 0
    while idx < bytes.count {
      if bytes[idx] == 0x25, idx + 2 < bytes.count,
        let d1 = hexNibble(bytes[idx + 1]),
        let d2 = hexNibble(bytes[idx + 2])
      {
        out.append((d1 << 4) | d2)
        idx += 3
      } else {
        out.append(bytes[idx])
        idx += 1
      }
    }
    return String(decoding: out, as: UTF8.self)
  }

  private static func isSafeSvgFragment(_ lower: String) -> Bool {
    let blocked = [
      "<script", "<foreignobject", "<iframe", "<object", "<embed",
      "<use", "<set", "<animate", "&#", "javascript:", "vbscript:",
      "data:text/html", "text/html",
    ]
    if blocked.contains(where: { lower.contains($0) }) {
      return false
    }
    return lower.range(of: "(?:^|[^a-z0-9_-])on[a-z]+\\s*=", options: .regularExpression) == nil
  }

  private static func isSafeInlineSvgHeader(_ headerLower: String) -> Bool {
    let parts = headerLower.split(separator: ";", omittingEmptySubsequences: false).map {
      $0.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    guard parts.first == "data:image/svg+xml" else { return false }
    return parts.dropFirst().allSatisfy { param in
      !param.contains("base64") && (param == "charset=utf-8" || param == "utf8")
    }
  }

  static func isSafeSnapshotDataUrl(_ url: String) -> Bool {
    guard !url.isEmpty, url.utf8.count <= maxSnapshotBytes, let comma = url.firstIndex(of: ",") else {
      return false
    }
    let headerLower = url[..<comma].lowercased()
    let payload = String(url[url.index(after: comma)...])
    guard !payload.isEmpty else { return false }
    if headerLower == "data:image/png;base64"
      || headerLower == "data:image/jpeg;base64"
      || headerLower == "data:image/webp;base64"
      || headerLower == "data:image/avif;base64"
    {
      return payload.unicodeScalars.allSatisfy {
        ($0.value >= 65 && $0.value <= 90)
          || ($0.value >= 97 && $0.value <= 122)
          || ($0.value >= 48 && $0.value <= 57)
          || $0 == "+" || $0 == "/" || $0 == "="
          || $0 == "\n" || $0 == "\r" || $0 == " " || $0 == "\t"
      }
    }
    guard isSafeInlineSvgHeader(headerLower) else { return false }
    if !isSafeSvgFragment(payload.lowercased()) { return false }
    var cur = payload
    for _ in 0..<3 {
      let next = percentDecodeLossy(cur)
      if next == cur { break }
      if !isSafeSvgFragment(next.lowercased()) { return false }
      cur = next
    }
    return true
  }
}
