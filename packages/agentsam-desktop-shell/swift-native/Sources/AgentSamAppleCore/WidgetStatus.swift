import Foundation

/// Deliberately anonymous snapshot. No account identifiers, session tokens,
/// names, prompts, task text, screen content or approval details.
public struct AgentSamWidgetStatus: Codable, Equatable, Sendable {
    public let observedAt: Date
    public let signedIn: Bool
    public let devices: Int?
    public let activeTerminals: Int?
    public let pendingApprovals: Int?
    public init(observedAt: Date = .now, signedIn: Bool, devices: Int?, activeTerminals: Int?, pendingApprovals: Int?) {
        self.observedAt = observedAt; self.signedIn = signedIn
        self.devices = signedIn ? devices.map { max(0, $0) } : nil
        self.activeTerminals = signedIn ? activeTerminals.map { max(0, $0) } : nil
        self.pendingApprovals = signedIn ? pendingApprovals.map { max(0, $0) } : nil
    }
    public func isFresh(now: Date = .now) -> Bool {
        let age = now.timeIntervalSince(observedAt)
        return (0...300).contains(age)
    }
}
public struct AgentSamWidgetStore {
    public let group: String
    public init?(bundle: Bundle = .main) {
        guard let group = bundle.object(forInfoDictionaryKey: "AgentSamWidgetAppGroup") as? String,
              !group.isEmpty, !group.contains("$(") else { return nil }
        self.group = group
    }
    private var url: URL? { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.appendingPathComponent("agentsam-widget-status-v1.json") }
    public func write(_ snapshot: AgentSamWidgetStatus) throws {
        guard let url else { throw CocoaError(.fileNoSuchFile) }
        try JSONEncoder().encode(snapshot).write(to: url, options: .atomic)
    }
    public func read() -> AgentSamWidgetStatus? {
        guard let url, let data = try? Data(contentsOf: url), data.count <= 4096 else { return nil }
        return try? JSONDecoder().decode(AgentSamWidgetStatus.self, from: data)
    }
    public func clear() {
        if let url { try? FileManager.default.removeItem(at: url) }
    }
}
