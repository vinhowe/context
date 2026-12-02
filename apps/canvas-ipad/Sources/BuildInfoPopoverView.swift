import SwiftUI
import UIKit

/// Compact build identity chip mounted inside `ReviewFloatingTrigger` for `Canvas Dev`.
struct BuildChipButton: View {
  @Environment(ReviewStore.self) private var review
  @Environment(\.colorScheme) private var colorScheme
  var compact: Bool = false
  @State private var showBuildPopover: Bool = false

  private var branchAccent: Color {
    colorScheme == .dark
      ? Color(red: 251.0 / 255.0, green: 191.0 / 255.0, blue: 36.0 / 255.0)
      : Color(red: 180.0 / 255.0, green: 83.0 / 255.0, blue: 9.0 / 255.0)
  }

  var body: some View {
    if let buildLabel = review.buildDisplayLabel {
      Divider().frame(height: 18)

      Button {
        showBuildPopover.toggle()
      } label: {
        HStack(spacing: 5) {
          Text(buildLabel)
            .font(.caption.weight(.medium).monospacedDigit())
            .lineLimit(1)
            .truncationMode(.tail)
            .frame(maxWidth: compact ? 76 : 108, alignment: .leading)
            .foregroundStyle(review.isOffMainBuild ? branchAccent : .secondary)
          if review.buildDirty {
            Circle()
              .fill(branchAccent)
              .frame(width: 5, height: 5)
          }
        }
      }
      .buttonStyle(
        ConcentricBarButtonStyle(
          active: showBuildPopover,
          horizontalPadding: 9,
          minWidth: 36
        )
      )
      .popover(isPresented: $showBuildPopover, arrowEdge: .bottom) {
        BuildInfoPopoverView()
          .environment(review)
      }
      .accessibilityLabel("Inspect running build")
      .accessibilityIdentifier("debug-build-chip")
    }
  }
}

/// Popover showing running iPad build identity (branch, commit SHA, subject) and included verify issues from Hub.
struct BuildInfoPopoverView: View {
  @Environment(ReviewStore.self) private var review
  @Environment(\.colorScheme) private var colorScheme
  @State private var copiedSha: Bool = false

  private var accentAmber: Color {
    colorScheme == .dark
      ? Color(red: 251.0 / 255.0, green: 191.0 / 255.0, blue: 36.0 / 255.0)
      : Color(red: 180.0 / 255.0, green: 83.0 / 255.0, blue: 9.0 / 255.0)
  }

  private var branchLabel: String {
    review.buildBranch ?? "detached"
  }

  private var shortSha: String {
    guard let sha = review.buildCommit, !sha.isEmpty else { return "" }
    return String(sha.prefix(7))
  }

  private var isMain: Bool {
    if let branch = review.buildBranch { return branch == "main" }
    return review.buildSummary?.onMain == true
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      headerRow
      identityCard
      verifySection
      if let summary = review.buildSummary, summary.missingVerifyCount > 0 {
        Divider()
        CopyText(
          id: summary.missingVerifyCount == 1 ? "dev.build.missing_one" : "dev.build.missing_other",
          fallback: "\(summary.missingVerifyCount) verify issues not in this build",
          params: ["count": "\(summary.missingVerifyCount)"],
          textStyle: .caption
        )
        .foregroundStyle(.secondary)
      }
    }
    .padding(14)
    .frame(width: 310)
    .task {
      await review.refreshBuildSummary()
    }
  }

  private var headerRow: some View {
    HStack(spacing: 6) {
      CopyText(id: "dev.build.title", fallback: "Build", textStyle: .subheadline, bold: true)
      statusTag(
        id: isMain ? "dev.build.main" : "dev.build.branch",
        fallback: isMain ? "Main" : "Branch",
        highlight: !isMain
      )
      if review.buildDirty {
        statusTag(id: "dev.build.dirty", fallback: "Dirty", highlight: true)
      }
      Spacer()
    }
  }

  private func statusTag(id: String, fallback: String, highlight: Bool) -> some View {
    CopyText(id: id, fallback: fallback, textStyle: .caption2, bold: true)
      .padding(.horizontal, 7)
      .padding(.vertical, 2)
      .foregroundStyle(highlight ? accentAmber : .secondary)
      .background(
        (highlight ? accentAmber.opacity(0.16) : Color.primary.opacity(0.08)),
        in: Capsule()
      )
      .overlay(
        Capsule()
          .strokeBorder(highlight ? accentAmber.opacity(0.45) : Color.primary.opacity(0.14), lineWidth: 1)
      )
  }

  private var identityCard: some View {
    VStack(alignment: .leading, spacing: 5) {
      HStack(spacing: 8) {
        Text(branchLabel)
          .font(.footnote.weight(.semibold))
          .lineLimit(1)
          .truncationMode(.middle)
        Spacer(minLength: 4)
        if !shortSha.isEmpty {
          Button {
            if let sha = review.buildCommit {
              UIPasteboard.general.string = sha
              copiedSha = true
              Task {
                try? await Task.sleep(for: .seconds(1.4))
                copiedSha = false
              }
            }
          } label: {
            Group {
              if copiedSha {
                CopyText(id: "dev.build.copied", fallback: "Copied", textStyle: .caption)
              } else {
                Text(shortSha)
                  .font(.caption.weight(.medium).monospacedDigit())
              }
            }
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Copy commit SHA")
        }
      }
      if let subject = review.buildSummary?.subject, !subject.isEmpty {
        Text(subject)
          .font(.caption)
          .foregroundStyle(.secondary)
          .lineLimit(2)
      }
    }
    .padding(10)
    .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
  }

  private var verifySection: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        CopyText(id: "dev.build.included_heading", fallback: "Included verify issues", textStyle: .caption)
          .foregroundStyle(.secondary)
        Spacer()
        if let summary = review.buildSummary {
          Text("\(summary.includedVerify.count)")
            .font(.caption.weight(.semibold).monospacedDigit())
            .foregroundStyle(.secondary)
        }
      }

      if review.buildSummaryLoading {
        CopyText(id: "dev.build.checking", fallback: "Checking build ancestry...", textStyle: .caption)
          .foregroundStyle(.secondary)
      } else if let summary = review.buildSummary {
        if summary.includedVerify.isEmpty {
          CopyText(
            id: "dev.build.none_included",
            fallback: "No pending verify issues in this build.",
            textStyle: .caption
          )
          .foregroundStyle(.secondary)
        } else {
          VStack(alignment: .leading, spacing: 4) {
            ForEach(summary.includedVerify.prefix(8)) { issue in
              HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(issue.id)
                  .font(.caption2.weight(.semibold).monospacedDigit())
                  .foregroundStyle(accentAmber)
                Text(issue.title)
                  .font(.caption)
                  .lineLimit(1)
                  .truncationMode(.tail)
              }
              .padding(.horizontal, 8)
              .padding(.vertical, 5)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            }
          }
        }
      } else {
        CopyText(id: "dev.build.offline", fallback: "Verify details unavailable offline.", textStyle: .caption)
          .foregroundStyle(.secondary)
      }
    }
  }
}
