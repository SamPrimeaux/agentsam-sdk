import Foundation

/// Non-secret installation sign-in readiness. A missing projection means an
/// older host; it does not mean every provider is configured.
public struct StudioNativeOAuthAvailability: Decodable, Equatable, Sendable {
    public let id: String
    public let label: String
    public let available: Bool
}
public struct StudioPublicConfig: Decodable, Sendable {
    public let ok: Bool
    public let schema: String
    public let app_id: String
    public let origin: String?
    public let native_oauth_providers: [StudioNativeOAuthAvailability]?
}

public struct StudioConnectionRecord: Decodable, Equatable, Sendable {
    public struct Account: Decodable, Equatable, Sendable {
        public let account_label: String?
        public let accountLabel: String?
        public let connection_id: String?
        public let connectionId: String?
        public let cloudflare_account_id: String?
        public let cloudflareAccountId: String?
        public let preferred: Bool?
        public var label: String? { account_label ?? accountLabel }
        public var providerAccountID: String? {
            // Canonical selection route accepts an explicit 32-hex provider account.
            let candidate = cloudflare_account_id ?? cloudflareAccountId ?? connection_id ?? connectionId
            guard let candidate, candidate.range(of: "^[a-fA-F0-9]{32}$", options: .regularExpression) != nil else { return nil }
            return candidate
        }
    }
    public let provider: String
    public let label: String?
    public let display_name: String?
    public let kind: String
    public let status: String
    public let available: Bool?
    public let account_selection_required: Bool?
    public let accounts: [Account]?
    public let connection: Account?
    public var accountChoices: [Account] {
        var seen = Set<String>()
        return ((accounts ?? []) + (connection.map { [$0] } ?? [])).filter {
            guard let id = $0.providerAccountID else { return false }
            return seen.insert(id.lowercased()).inserted
        }
    }
    public var title: String { display_name ?? label ?? provider }
}
public struct StudioOAuthGrantInventory: Decodable, Equatable, Sendable {
    public struct Provider: Decodable, Equatable, Sendable {
        public let provider: String
        public let activeCount: Int
        public let status: String
    }
    public let available: Bool
    public let providers: [Provider]
}
public struct StudioInstalledPlugin: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let plugin_key: String
    public let provider_key: String
    public let installation_key: String
    public let plugin_kind: String
    public let auth_type: String
    public let display_name: String
    public let setup_status: String
    public let health_status: String
    public let connection_ref: String?
    public var supportsTargetedDisconnect: Bool {
        if provider_key == "cloudflare" { return false } // always select an explicit provider account
        if plugin_kind == "mcp" && auth_type == "oauth" { return StudioOAuthStart.validPluginID(id) }
        return plugin_kind == "oauth" &&
            ["google_drive","google_calendar","google_cloud","google_gmail","github"].contains(provider_key) &&
            connection_ref?.hasPrefix(provider_key + ":") == true
    }
}
public struct StudioConnections: Decodable, Sendable {
    public let ok: Bool
    public let account_id: String?
    public let connections: [StudioConnectionRecord]
    public let plugins: [StudioInstalledPlugin]
    public let oauth_status: StudioOAuthGrantInventory
}
public struct StudioPlatformPlugin: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let pluginKey: String
    public let name: String
    public let kind: String
    public let provider: String
    public let connectable: Bool?
    public let installed: Bool
    public let enabled: Bool
    public let setupStatus: String
    public let surface: String
    /// Cloudflare permission-pack installs are intentionally omitted from the
    /// platform catalog. The account registry is their owner and source.
    public static func cloudflarePermissionPack(_ installed: StudioInstalledPlugin) -> Self? {
        guard installed.provider_key == "cloudflare", installed.plugin_kind == "oauth",
              StudioOAuthStart.validPluginKey(installed.plugin_key) else { return nil }
        return Self(id: installed.id, pluginKey: installed.plugin_key, name: installed.display_name,
                    kind: installed.plugin_kind, provider: installed.provider_key, connectable: true,
                    installed: true, enabled: true, setupStatus: installed.setup_status, surface: "integration")
    }
}
public struct StudioPluginCatalog: Decodable, Sendable {
    public let ok: Bool?
    public let account_id: String?
    public let platformPlugins: [StudioPlatformPlugin]
}
public struct StudioOAuthStart: Sendable {
    public let authorizeURL: URL
    public let callbackProvider: String
    public let name: String

    public static func validateAuthorizeURL(_ raw: String) throws -> URL {
        guard raw.utf8.count <= 16384,
              let parts = URLComponents(string: raw), parts.scheme == "https",
              let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.fragment == nil,
              let url = parts.url else { throw StudioError.invalidResponse }
        return url
    }
    static func validProvider(_ raw: String) -> Bool {
        raw.range(of: "^[a-z0-9_-]{1,40}$", options: .regularExpression) != nil
    }
    static func validPluginKey(_ raw: String) -> Bool {
        raw.range(of: "^[a-z0-9][a-z0-9-]{1,79}$", options: .regularExpression) != nil
    }
    static func validPluginID(_ raw: String, registered: Bool = false) -> Bool {
        raw.range(of: registered ? "^plg_[a-fA-F0-9]{8,}$" : "^plg_[a-zA-Z0-9]+$", options: .regularExpression) != nil && raw.count <= 128
    }
    static func returnURL(provider: String) throws -> String {
        guard validProvider(provider) else { throw StudioError.invalidRoute }
        var parts = URLComponents(string: "agentsamstudio://connection/callback")!
        parts.queryItems = [.init(name: "provider", value: provider),
                            .init(name: "to", value: "/admin/settings/customize?view=plugins")]
        guard let url = parts.url else { throw StudioError.invalidRoute }
        return url.absoluteString
    }
    /// Callback is a navigation hint only. It carries no identity or grant
    /// proof; the host must re-fetch the account's registry after return.
    public func validateReturn(_ url: URL) throws -> String {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme == NativeLoginRequest.callbackScheme, parts.host == "connection",
              parts.path == "/callback", parts.user == nil, parts.password == nil,
              parts.port == nil, parts.fragment == nil else { throw StudioError.invalidCallback }
        let items = parts.queryItems ?? []
        let allowed = Set(["provider", "connection", "result", "error", "to", "gmail"])
        guard Set(items.map(\.name)).count == items.count, items.allSatisfy({ allowed.contains($0.name) }),
              let provider = items.first(where: { $0.name == "connection" })?.value ?? items.first(where: { $0.name == "provider" })?.value,
              provider == callbackProvider,
              items.filter({ $0.name == "provider" || $0.name == "connection" }).allSatisfy({ $0.value == callbackProvider })
              else { throw StudioError.invalidCallback }
        // Gmail's established callback uses gmail=connected rather than a
        // result field. Do not reinterpret this marker for any other provider.
        if let gmail = items.first(where: { $0.name == "gmail" }) {
            guard callbackProvider == "google_gmail", gmail.value == "connected",
                  !items.contains(where: { $0.name == "result" || $0.name == "error" })
            else { throw StudioError.invalidCallback }
            return "connected"
        }
        guard let result = items.first(where: { $0.name == "result" })?.value,
              ["connected", "verification_required", "account_selection_required", "error"].contains(result)
        else { throw StudioError.invalidCallback }
        // Do not expose arbitrary error strings or navigation targets.
        return result
    }
}
