import Foundation

// Wire projections of server-owned routes, not new resource schemas.
public struct StudioAccount: Decodable, Equatable, Sendable {
    public let id: String
    public let display_name: String?
    public let email: String?
}

public struct StudioContext: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let authenticated: Bool
    public let auth_type: String
    public let account_id: String
    public let session_id: String?
    public let account: StudioAccount
}

public struct StudioSession: Decodable, Equatable, Identifiable, Sendable {
    public let conversation_id: String
    public let account_id: String
    public let title: String
    public let state: String
    public let updated_at: Int
    public let session_kind: String?
    public let project_id: String?
    public let last_turn_status: String?
    public let last_model_key: String?
    public let message_count: Int?
    public var id: String { conversation_id }
    public var updatedDate: Date { Date(timeIntervalSince1970: Double(updated_at)) }
}

public struct SessionCursor: Decodable, Equatable, Sendable {
    public let updated_at: Int
    public let id: String
}

public struct StudioSessionPage: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let account_id: String
    public let sessions: [StudioSession]
    public let until: Int
    public let next_cursor: SessionCursor?
}

public struct StudioSessionVersion: Equatable, Sendable {
    public let session: StudioSession
    public let etag: String
}

public struct MachineEvidence: Decodable, Equatable, Sendable {
    public let code: String
    public let label: String
    public let verification: String
    public let reachability: String
}

public struct StudioMachine: Decodable, Equatable, Identifiable, Sendable {
    public let instanceId: String
    public let connectionId: String
    public let name: String
    public let provider: String
    public let platform: String?
    public let substrate: String
    public let health: String
    public let runtimeAdapter: String
    public let executionLane: String?
    public let deviceStatus: MachineEvidence?
    public var id: String { connectionId }
    // Pairing alone is not proof of online status.
    public var observedStatus: String { deviceStatus?.label ?? health }
}

public struct StudioMachineInventory: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let accountId: String
    public let machines: [StudioMachine]
}

public struct StudioTerminalSession: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let account_id: String
    public let connection_id: String
    public let daemon_session_id: String
    public let status: String
    public let cwd: String?
    public let surface: String?
}
public struct StudioTerminalInventory: Decodable, Equatable, Sendable {
    public let ok: Bool
    public let sessions: [StudioTerminalSession]
}
public struct NativeLoginResponse: Decodable, Sendable {
    public let ok: Bool
    public let session_id: String
    public let account_id: String?
}

public struct StudioChatMessage: Decodable, Equatable, Sendable {
    public let id: String?
    public let role: String?
    public let content: String?
    public let status: String?
}

public struct StudioChatTranscript: Decodable, Equatable, Sendable {
    public let messages: [StudioChatMessage]
    public let source: String
    public let recoverable: Bool?
}

public struct StudioPendingApproval: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let accountId: String
    public let actionSummary: String
    public let riskLevel: String
    public let status: String
}
