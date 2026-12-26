import AgentSamIslandCore
import SwiftUI

/// A presentation-only model driven by the existing Rust snapshot protocol.
final class NativeStatusModel: ObservableObject {
    @Published private(set) var snapshotReceived = false
    @Published private(set) var signedIn = false
    @Published private(set) var unreadCount = 0
    @Published private(set) var notifications: NotificationAuthorization = .unavailable

    func update(snapshotReceived: Bool, signedIn: Bool, unreadCount: Int, notifications: NotificationAuthorization) {
        if self.snapshotReceived != snapshotReceived { self.snapshotReceived = snapshotReceived }
        if self.signedIn != signedIn { self.signedIn = signedIn }
        if self.unreadCount != unreadCount { self.unreadCount = unreadCount }
        if self.notifications != notifications { self.notifications = notifications }
    }
}

struct NativeStatusView: View {
    @ObservedObject var model: NativeStatusModel
    let command: (String) -> Void
    let hostAction: (HostAction) -> Void

    private var accountLabel: String {
        !model.snapshotReceived ? "Connecting…" : model.signedIn ? "Signed in" : "Not signed in"
    }

    private var notificationLabel: String {
        switch model.notifications {
        case .authorized: return "Allowed"
        case .denied: return "Not allowed"
        case .notDetermined: return "Not configured"
        case .unavailable: return "Unavailable"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .center, spacing: 12) {
                Image(systemName: "sparkles")
                    .font(.system(size: 24, weight: .medium))
                    .foregroundStyle(Color.accentColor)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text("AgentSam").font(.title2.weight(.semibold))
                    Text("Desktop status").foregroundStyle(.secondary)
                }
                Spacer()
                Button("Open Workspace") { hostAction(.open) }
                    .buttonStyle(.borderedProminent)
            }

            GroupBox {
                VStack(alignment: .leading, spacing: 10) {
                    statusRow("Account", value: accountLabel, symbol: "person.crop.circle")
                    Divider()
                    statusRow("Unread notifications", value: model.snapshotReceived && model.signedIn ? String(model.unreadCount) : "—", symbol: "bell")
                    Divider()
                    HStack {
                        statusRow("System notifications", value: notificationLabel, symbol: "bell.badge")
                        Button("Settings…") { hostAction(.permissionNotifications) }
                            .controlSize(.small)
                    }
                }
                .padding(5)
            }

            HStack(spacing: 8) {
                action("New Chat", "plus.bubble", "chat.new")
                action("Quick Capture", "square.and.pencil", "chat.quick_capture")
                action("Terminal", "terminal", "view.open_terminal")
            }
            Button {
                command("settings.open")
            } label: {
                Label("AgentSam Settings", systemImage: "gearshape")
            }
            .buttonStyle(.link)
        }
        .padding(20)
        .frame(width: 440)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func statusRow(_ title: String, value: String, symbol: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: symbol)
                .foregroundStyle(.secondary)
                .frame(width: 18)
                .accessibilityHidden(true)
            Text(title)
            Spacer()
            Text(value)
                .fontWeight(.medium)
                .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }

    private func action(_ title: String, _ icon: String, _ id: String) -> some View {
        Button { command(id) } label: {
            Label(title, systemImage: icon)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.bordered)
    }
}
