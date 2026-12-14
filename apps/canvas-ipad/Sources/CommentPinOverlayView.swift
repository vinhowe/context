import SwiftUI

/// Teardrop comment pin silhouette with crisp bottom-left anchor corner matching Web `CommentPinLayer.svelte`.
struct CommentTeardropShape: InsettableShape {
  var insetAmount: CGFloat = 0

  func inset(by amount: CGFloat) -> some InsettableShape {
    var copy = self
    copy.insetAmount += amount
    return copy
  }

  func path(in rawRect: CGRect) -> Path {
    let rect = rawRect.insetBy(dx: insetAmount, dy: insetAmount)
    let r = max(1, min(rect.width, rect.height) * 0.5)
    let tipR: CGFloat = min(4, r)
    var path = Path()
    path.move(to: CGPoint(x: rect.minX + tipR, y: rect.maxY))
    path.addArc(
      tangent1End: CGPoint(x: rect.minX, y: rect.maxY),
      tangent2End: CGPoint(x: rect.minX, y: rect.maxY - tipR),
      radius: tipR
    )
    path.addLine(to: CGPoint(x: rect.minX, y: rect.minY + r))
    path.addArc(
      center: CGPoint(x: rect.minX + r, y: rect.minY + r),
      radius: r,
      startAngle: .degrees(180),
      endAngle: .degrees(270),
      clockwise: false
    )
    path.addLine(to: CGPoint(x: rect.maxX - r, y: rect.minY))
    path.addArc(
      center: CGPoint(x: rect.maxX - r, y: rect.minY + r),
      radius: r,
      startAngle: .degrees(270),
      endAngle: .degrees(90),
      clockwise: false
    )
    path.closeSubpath()
    return path
  }
}

/// Native SwiftUI viewport layer projecting FigJam-style spatial comment pins, drag-to-reposition,
/// draft pin indicator, and the anchored floating thread popover.
struct CommentPinOverlayView: View {
  let bridge: CanvasEngineBridge
  let viewportSize: CGSize

  @State private var draggedId: String? = nil
  @State private var dragTranslation: CGSize = .zero
  @State private var suppressedTapId: String? = nil

  var body: some View {
    ZStack(alignment: .topLeading) {
      if bridge.commentOverlay.comments_visible {
        ForEach(bridge.commentOverlay.clusters) { cluster in
          pinView(for: cluster)
        }
      }

      if let draft = bridge.draftCommentPin {
        draftPinView(at: CGPoint(x: draft.screenX, y: draft.screenY))
      }

      if bridge.draftCommentPin != nil || bridge.activeCommentThread != nil {
        CommentThreadPopoverView(bridge: bridge, viewportSize: viewportSize)
      }
    }
    .frame(width: viewportSize.width, height: viewportSize.height, alignment: .topLeading)
  }

  @ViewBuilder
  private func pinView(for cluster: CanvasCommentPinCluster) -> some View {
    let isDragging = draggedId == cluster.id
    let isActive = bridge.activeCommentId.map { cluster.thread_ids.contains($0) } ?? false
    let x = CGFloat(cluster.screen_x) + (isDragging ? dragTranslation.width : 0)
    let y = CGFloat(cluster.screen_y) + (isDragging ? dragTranslation.height : 0)
    let pinWidth: CGFloat = cluster.count > 1 ? 36 : (cluster.reply_count > 0 ? 54 : 34)
    let pinHeight: CGFloat = 34

    Button {
      if suppressedTapId == cluster.id || draggedId == cluster.id {
        suppressedTapId = nil
        return
      }
      bridge.selectCommentCluster(cluster)
    } label: {
      HStack(spacing: 4) {
        if cluster.count > 1 {
          Text("\(cluster.count)")
            .font(.caption.weight(.semibold).monospacedDigit())
            .foregroundStyle(.primary)
        } else {
          ZStack {
            Circle()
              .fill(CanvasCommentFormatting.authorColor(hue: cluster.author_hue))
              .frame(width: 24, height: 24)
            if cluster.resolved {
              ContextIcon(.check, size: 12, strokeWidth: 2.4)
                .foregroundStyle(.white)
            } else {
              Text(CanvasCommentFormatting.authorInitials(cluster.author_name))
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(.white)
            }
          }
          if cluster.reply_count > 0 {
            Text("+\(cluster.reply_count)")
              .font(.caption2.weight(.medium).monospacedDigit())
              .foregroundStyle(.secondary)
          }
        }
      }
      .padding(.horizontal, 5)
      .frame(minWidth: pinWidth, minHeight: pinHeight)
      .background(
        CommentTeardropShape()
          .fill(Color(uiColor: .secondarySystemBackground))
          .overlay(
            CommentTeardropShape()
              .strokeBorder(
                isActive ? Color.primary : Color(uiColor: .systemBackground).opacity(0.95),
                lineWidth: isActive ? 2.2 : 1.8
              )
          )
          .shadow(color: .black.opacity(isActive || isDragging ? 0.24 : 0.16), radius: isDragging ? 8 : 4, y: 2)
      )
      .opacity(cluster.resolved && !isActive ? 0.68 : 1.0)
      .scaleEffect(isActive || isDragging ? 1.08 : 1.0)
      .animation(.spring(response: 0.2, dampingFraction: 0.8), value: isActive)
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("comment-pin-\(cluster.id)")
    .accessibilityLabel(
      cluster.count > 1
        ? "\(cluster.count) comments"
        : "\(cluster.author_name): \(cluster.preview)"
    )
    .highPriorityGesture(
      DragGesture(minimumDistance: 6)
        .onChanged { value in
          guard !bridge.isReadOnly, cluster.count == 1 else { return }
          draggedId = cluster.id
          suppressedTapId = cluster.id
          dragTranslation = value.translation
        }
        .onEnded { value in
          guard draggedId == cluster.id else { return }
          let finalX = cluster.screen_x + Double(value.translation.width)
          let finalY = cluster.screen_y + Double(value.translation.height)
          draggedId = nil
          dragTranslation = .zero
          bridge.moveCommentAnchor(nodeId: cluster.id, x: finalX, y: finalY)
          Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(120))
            if suppressedTapId == cluster.id {
              suppressedTapId = nil
            }
          }
        }
    )
    .position(x: x + pinWidth * 0.5, y: y - pinHeight * 0.5)
  }

  private func draftPinView(at point: CGPoint) -> some View {
    ZStack {
      CommentTeardropShape()
        .fill(Color.primary)
        .overlay(
          CommentTeardropShape()
            .strokeBorder(Color(uiColor: .systemBackground), lineWidth: 2)
        )
        .shadow(color: .black.opacity(0.24), radius: 6, y: 2)
      ContextIcon(.messageSquare, size: 14)
        .foregroundStyle(Color(uiColor: .systemBackground))
    }
    .frame(width: 34, height: 34)
    .position(x: point.x + 17, y: point.y - 17)
    .allowsHitTesting(false)
    .accessibilityIdentifier("comment-draft-pin")
  }
}
