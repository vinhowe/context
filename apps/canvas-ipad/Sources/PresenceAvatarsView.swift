import SwiftUI

private extension ScreenPeerPresence {
  var isAgentPeer: Bool {
    is_agent || client_kind == "agent"
  }

  var avatarInitial: String? {
    for scalar in display_name.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars {
      if CharacterSet.alphanumerics.contains(scalar) {
        return String(scalar).uppercased()
      }
    }
    return nil
  }

  var avatarColor: Color {
    OklchColor(l: 0.55, c: 0.15, h: hue).swiftUIColor
  }

  var clientKindCopyId: String {
    switch client_kind {
    case "ipad": "presence.kind_ipad"
    case "desktop": "presence.kind_desktop"
    case "agent": "presence.kind_agent"
    case "guest": "presence.kind_guest"
    default: "presence.kind_web"
    }
  }

  var clientKindFallback: String {
    switch client_kind {
    case "ipad": "iPad"
    case "desktop": "Desktop"
    case "agent": "Agent"
    case "guest": "Guest"
    default: "Web"
    }
  }
}

/// Figma-style overlapping circular presence bubbles for the iPad top bar.
/// Supports Apple Pencil / trackpad hover tooltips per peer and a native tap popover listing everyone in the board.
struct PresenceAvatarsView: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let peers: [ScreenPeerPresence]
  var compact: Bool = false

  @State private var isPopoverPresented = false

  private var maxVisible: Int {
    compact ? 2 : 4
  }

  private var partitioned: (visible: [ScreenPeerPresence], overflow: [ScreenPeerPresence]) {
    if peers.count <= maxVisible {
      return (peers, [])
    }
    let keep = max(1, maxVisible - 1)
    return (Array(peers.prefix(keep)), Array(peers.dropFirst(keep)))
  }

  private func resolvedKindLabel(for peer: ScreenPeerPresence) -> String {
    review?.entry(id: peer.clientKindCopyId)?.template ?? peer.clientKindFallback
  }

  private func showsKindBadge(for peer: ScreenPeerPresence) -> Bool {
    let name = peer.display_name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let kind = resolvedKindLabel(for: peer).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return !kind.isEmpty && name != kind
  }

  private func hoverLabel(for peer: ScreenPeerPresence) -> String {
    if showsKindBadge(for: peer) {
      return "\(peer.display_name), \(resolvedKindLabel(for: peer))"
    }
    return peer.display_name
  }

  private var overflowHoverLabel: String {
    let names = partitioned.overflow.map(\.display_name)
    if names.isEmpty { return "" }
    return names.joined(separator: ", ")
  }

  var body: some View {
    let groups = partitioned
    Button {
      tooltipCoordinator?.dismiss()
      isPopoverPresented.toggle()
    } label: {
      HStack(spacing: -6) {
        ForEach(groups.visible) { peer in
          avatarCircle(for: peer, diameter: 26)
            .canvasHoverTooltip(
              id: "presence.\(peer.client_id)",
              label: hoverLabel(for: peer),
              placement: .bottomTrailing,
              enabled: !isPopoverPresented
            )
        }

        if !groups.overflow.isEmpty {
          overflowCircle(count: groups.overflow.count)
            .canvasHoverTooltip(
              id: "presence.overflow",
              label: overflowHoverLabel,
              placement: .bottomTrailing,
              enabled: !isPopoverPresented
            )
        }
      }
      .padding(.horizontal, 6)
      .frame(minHeight: 36)
      .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
    .buttonStyle(NativeTapButtonStyle())
    .accessibilityLabel(accessibilitySummary)
    .accessibilityIdentifier("topbar-presence-avatars")
    .popover(isPresented: $isPopoverPresented, arrowEdge: .top) {
      presencePopoverContent
    }
  }

  private var accessibilitySummary: String {
    let heading = review?.entry(id: "presence.in_doc_heading")?.template ?? "In this board"
    let names = peers.map(\.display_name).joined(separator: ", ")
    return "\(heading): \(names)"
  }

  private func avatarCircle(for peer: ScreenPeerPresence, diameter: CGFloat) -> some View {
    ZStack {
      Circle()
        .fill(peer.avatarColor)

      if peer.isAgentPeer || peer.avatarInitial == nil {
        Image(systemName: peer.clientKindSymbol)
          .font(.system(size: diameter * 0.44, weight: .semibold))
          .foregroundStyle(.white)
      } else if let initial = peer.avatarInitial {
        Text(initial)
          .font(.system(size: diameter * 0.46, weight: .semibold))
          .opticalCapTrim(systemSize: diameter * 0.46, weight: .semibold)
          .foregroundStyle(.white)
      }
    }
    .frame(width: diameter, height: diameter)
    .overlay(
      Circle()
        .stroke(Color(uiColor: .systemBackground), lineWidth: 2)
    )
  }

  private func overflowCircle(count: Int) -> some View {
    ZStack {
      Circle()
        .fill(Color(uiColor: .secondarySystemFill))
      Text("+\(count)")
        .font(.system(size: 10, weight: .semibold).monospacedDigit())
        .opticalCapTrim(systemSize: 10, weight: .semibold)
        .foregroundStyle(Color.primary)
    }
    .frame(width: 26, height: 26)
    .overlay(
      Circle()
        .stroke(Color(uiColor: .systemBackground), lineWidth: 2)
    )
  }

  private var presencePopoverContent: some View {
    VStack(alignment: .leading, spacing: 8) {
      CopyText(
        id: "presence.in_doc_heading",
        fallback: "In this board",
        textStyle: .caption,
        bold: true,
        opticalCapTrim: true
      )
      .foregroundStyle(.secondary)

      VStack(alignment: .leading, spacing: 6) {
        ForEach(peers) { peer in
          HStack(spacing: 8) {
            avatarCircle(for: peer, diameter: 24)

            Image(systemName: peer.clientKindSymbol)
              .font(.caption.weight(.medium))
              .foregroundStyle(.secondary)
              .frame(width: 14)

            Text(peer.display_name)
              .font(.subheadline.weight(.medium))
              .opticalCapTrim(textStyle: .subheadline, weight: .medium)
              .lineLimit(1)

            if showsKindBadge(for: peer) {
              Spacer(minLength: 6)
              CopyText(
                id: peer.clientKindCopyId,
                fallback: peer.clientKindFallback,
                textStyle: .caption2,
                opticalCapTrim: true
              )
              .foregroundStyle(.secondary)
              .padding(.horizontal, 6)
              .padding(.vertical, 3)
              .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
            }
          }
        }
      }
    }
    .padding(12)
    .frame(minWidth: 200)
    .presentationCompactAdaptation(.popover)
  }
}
