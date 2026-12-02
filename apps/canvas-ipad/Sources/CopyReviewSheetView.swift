import SwiftUI

struct CopyReviewSheet: View {
  @Environment(ReviewStore.self) private var review
  @Environment(\.dismiss) private var dismiss

  let copyId: String
  let viewportSize: CGSize

  @State private var draftTemplate: String = ""
  @State private var issueNote: String = ""
  @State private var hasPinnedIssue: Bool = false

  private var canPinIssue: Bool {
    !issueNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    NavigationStack {
      Form {
        Section("Copy Provenance") {
          Text("copy:\(copyId)")
            .font(.system(size: 12).monospaced())
            .foregroundStyle(.secondary)
          TextField(
            review.text(id: "dev.copy_review.label_placeholder", fallback: "Label text"),
            text: $draftTemplate
          )
          HStack(spacing: 10) {
            Button {
              review.saveCopy(id: copyId, status: .draft, template: draftTemplate)
              dismiss()
            } label: {
              CopyText(id: "dev.copy_review.save_draft", fallback: "Save Draft")
            }
            .buttonStyle(.bordered)

            Button {
              review.saveCopy(id: copyId, status: .approved, template: draftTemplate)
              dismiss()
            } label: {
              CopyText(id: "dev.copy_review.approve_copy", fallback: "Approve Copy")
            }
            .buttonStyle(.borderedProminent)
            .tint(.green)
          }
        }

        Section("Pin Issue on This Control") {
          TextField(
            review.text(id: "dev.copy_review.issue_note_placeholder", fallback: "Optional bug or change note..."),
            text: $issueNote,
            axis: .vertical
          )
            .lineLimit(2...4)
            .onKeyPress(phases: .down) { press in
              guard isSubmitIssueKeyPress(press), canPinIssue else { return .ignored }
              pinIssue()
              return .handled
            }
          Button {
            pinIssue()
          } label: {
            CopyText(id: "dev.copy_review.pin_issue", fallback: "Pin Issue")
          }
          .disabled(!canPinIssue)
          .keyboardShortcut(.return, modifiers: .command)
        }
      }
      .background {
        if canPinIssue {
          Button("") {
            pinIssue()
          }
          .keyboardShortcut(.return, modifiers: .control)
          .opacity(0)
          .frame(width: 0, height: 0)
          .accessibilityHidden(true)
        }
      }
      .navigationTitle("Review Copy")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button {
            dismiss()
          } label: {
            CopyText(id: "dev.copy_review.close", fallback: "Close")
          }
        }
      }
      .onAppear {
        hasPinnedIssue = false
        draftTemplate = review.entry(id: copyId)?.template ?? copyId
      }
    }
    .presentationDetents([.medium])
  }

  private func pinIssue() {
    guard canPinIssue, !hasPinnedIssue else { return }
    hasPinnedIssue = true
    review.createIssue(
      title: issueNote,
      intent: .change,
      later: false,
      copyId: copyId,
      viewport: viewportSize
    )
    dismiss()
  }
}
