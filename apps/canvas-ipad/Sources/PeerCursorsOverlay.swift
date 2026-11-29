import SwiftUI

/// Sharp filled Figma / Lucide `MousePointer2`-style cursor dart with its exact tip anchored at `(0, 0)`.
private struct FigmaPointerShape: Shape {
  func path(in rect: CGRect) -> Path {
    let w = rect.width
    let h = rect.height
    var path = Path()
    path.move(to: CGPoint(x: rect.minX, y: rect.minY))
    path.addLine(to: CGPoint(x: rect.minX + w, y: rect.minY + h * 0.39))
    path.addLine(to: CGPoint(x: rect.minX + w * 0.58, y: rect.minY + h * 0.49))
    path.addQuadCurve(
      to: CGPoint(x: rect.minX + w * 0.49, y: rect.minY + h * 0.58),
      control: CGPoint(x: rect.minX + w * 0.49, y: rect.minY + h * 0.49)
    )
    path.addLine(to: CGPoint(x: rect.minX + w * 0.39, y: rect.minY + h))
    path.closeSubpath()
    return path
  }
}

/// Renders remote peer presence cursors matching Web `PeerCursors.svelte`:
/// filled two-tone OKLCH pointer (`l: 0.65`) + darker pill (`l: 0.55`) with client-kind icon,
/// top-aligned so the pointer tip lands directly on `(screen_x, screen_y)`.
struct PeerCursorsOverlay: View {
  let peers: [ScreenPeerPresence]

  var body: some View {
    ZStack(alignment: .topLeading) {
      ForEach(peers) { peer in
        if let x = peer.screen_x, let y = peer.screen_y {
          peerCursorView(peer: peer)
            .offset(x: x, y: y)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .ignoresSafeArea()
    .allowsHitTesting(false)
  }

  private func peerCursorView(peer: ScreenPeerPresence) -> some View {
    let pointerColor = OklchColor(l: 0.65, c: 0.16, h: peer.hue).swiftUIColor
    let pillColor = OklchColor(l: 0.55, c: 0.15, h: peer.hue).swiftUIColor
    return HStack(alignment: .top, spacing: 4) {
      FigmaPointerShape()
        .fill(pointerColor)
        .overlay(
          FigmaPointerShape()
            .stroke(.white.opacity(0.92), style: StrokeStyle(lineWidth: 1, lineJoin: .round))
        )
        .frame(width: 16, height: 16)
        .shadow(color: .black.opacity(0.22), radius: 2, y: 1)

      HStack(spacing: 3) {
        Image(systemName: peer.clientKindSymbol)
          .font(.system(size: 9, weight: .semibold))
        Text(peer.display_name)
          .font(.system(size: 10, weight: .medium))
          .lineLimit(1)
      }
      .foregroundStyle(.white)
      .padding(.horizontal, 6)
      .padding(.vertical, 2.5)
      .background(pillColor, in: Capsule())
      .shadow(color: .black.opacity(0.18), radius: 3, y: 1)
    }
  }
}
