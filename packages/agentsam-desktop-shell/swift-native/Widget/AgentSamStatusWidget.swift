import AgentSamAppleCore
import SwiftUI
import WidgetKit

private struct StatusEntry: TimelineEntry {
    let date: Date
    let status: AgentSamWidgetStatus?
}
private struct StatusProvider: TimelineProvider {
    func placeholder(in context: Context) -> StatusEntry { .init(date: .now, status: nil) }
    func getSnapshot(in context: Context, completion: @escaping (StatusEntry) -> Void) {
        completion(.init(date: .now, status: AgentSamWidgetStore()?.read()))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<StatusEntry>) -> Void) {
        let now = Date()
        let status = AgentSamWidgetStore()?.read()
        let refreshed = now.addingTimeInterval(300)
        // Expire the displayed data even when the host has stopped refreshing.
        let expires = status?.observedAt.addingTimeInterval(301) ?? refreshed
        let entries = [StatusEntry(date: now, status: status)] +
            (expires > now && expires < refreshed ? [StatusEntry(date: expires, status: nil)] : [])
        completion(Timeline(entries: entries, policy: .after(refreshed)))
    }
}
private struct StatusWidgetView: View {
    let entry: StatusEntry
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("AgentSam", systemImage: "diamond.fill").font(.headline)
            if let status = entry.status, status.isFresh(now: entry.date), status.signedIn {
                Label("Signed in", systemImage: "checkmark.circle").foregroundStyle(.secondary).font(.caption)
                metric("Devices", status.devices, "desktopcomputer")
                metric("Active terminals", status.activeTerminals, "terminal")
                metric("Pending approvals", status.pendingApprovals, "checkmark.shield")
                Text(status.observedAt, style: .relative).font(.caption2).foregroundStyle(.secondary)
            } else {
                Spacer(minLength: 0)
                Label("Open AgentSam for live status", systemImage: "arrow.up.right").font(.callout)
                Spacer(minLength: 0)
            }
        }
        .privacySensitive()
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .containerBackground(.background, for: .widget)
        .widgetURL(URL(string: "agentsam-native-preview://workspace/approvals")!)
    }
    private func metric(_ title: String, _ count: Int?, _ symbol: String) -> some View {
        HStack {
            Label(title, systemImage: symbol).lineLimit(1)
            Spacer(minLength: 2)
            Text(count.map(String.init) ?? "—").fontWeight(.semibold).monospacedDigit()
        }.font(.caption)
    }
}

@main
struct AgentSamStatusWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "AgentSamStatus", provider: StatusProvider()) { entry in
            StatusWidgetView(entry: entry)
        }
        .configurationDisplayName("AgentSam Status")
        .description("Account status, connected device inventory and pending approvals. Tap to review in AgentSam.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}
