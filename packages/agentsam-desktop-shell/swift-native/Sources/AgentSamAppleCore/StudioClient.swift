import Foundation

public struct StudioHTTPResponse: Sendable {
    public let data: Data
    public let status: Int
    public let etag: String?
    public init(data: Data, status: Int, etag: String? = nil) {
        self.data = data; self.status = status; self.etag = etag
    }
}
public protocol StudioHTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> StudioHTTPResponse
}
private final class RejectRedirects: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        // Never send a session bearer or handoff to a redirect destination.
        completionHandler(nil)
    }
}
public final class StudioURLSessionTransport: StudioHTTPTransport, @unchecked Sendable {
    private let session: URLSession
    public init() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 20
        configuration.timeoutIntervalForResource = 30
        session = URLSession(configuration: configuration, delegate: RejectRedirects(), delegateQueue: nil)
    }
    deinit { session.invalidateAndCancel() }
    public func send(_ request: URLRequest) async throws -> StudioHTTPResponse {
        let (data, rawResponse) = try await session.data(for: request)
        guard let response = rawResponse as? HTTPURLResponse else { throw StudioError.invalidResponse }
        return StudioHTTPResponse(data: data, status: response.statusCode, etag: response.value(forHTTPHeaderField: "ETag"))
    }
}

public struct StudioClient: Sendable {
    public let origin: StudioOrigin
    private let transport: any StudioHTTPTransport
    public init(origin: StudioOrigin, transport: any StudioHTTPTransport = StudioURLSessionTransport()) {
        self.origin = origin; self.transport = transport
    }
    private func send(_ path: String, method: String = "GET", query: [URLQueryItem] = [], bearer: String? = nil,
                      accountID: String? = nil, body: Data? = nil, etag: String? = nil) async throws -> StudioHTTPResponse {
        var request = URLRequest(url: try origin.endpoint(path, query: query))
        request.httpMethod = method
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        request.setValue("1", forHTTPHeaderField: "X-AgentSam-Native-Client")
        if let bearer { request.setValue("Bearer " + bearer, forHTTPHeaderField: "Authorization") }
        if let accountID { request.setValue(accountID, forHTTPHeaderField: "x-agentsam-account") }
        if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let etag { request.setValue(etag, forHTTPHeaderField: "If-Match") }
        if path == "/api/connections/cloudflare/start" { request.setValue("json", forHTTPHeaderField: "X-Agentsam-Oauth") }
        let response: StudioHTTPResponse
        do { response = try await transport.send(request) }
        catch let error as StudioError { throw error }
        catch is CancellationError { throw CancellationError() }
        catch { throw StudioError.unavailable }
        switch response.status {
        case 200..<300: return response
        case 401: throw StudioError.authenticationRequired
        case 403: throw StudioError.accessDenied
        case 409, 412, 428: throw StudioError.sessionChanged
        default: throw StudioError.server(response.status)
        }
    }
    private func decode<T: Decodable>(_ type: T.Type, from response: StudioHTTPResponse) throws -> T {
        do { return try JSONDecoder().decode(type, from: response.data) }
        catch { throw StudioError.invalidResponse }
    }
    private func ensureOrigin(_ session: NativeSession) throws {
        guard session.origin == origin else { throw StudioError.authorityMismatch }
    }

    private func context(bearer: String, accountID: String?) async throws -> StudioContext {
        let response = try await send("/api/sdk/context", bearer: bearer, accountID: accountID)
        let value = try decode(StudioContext.self, from: response)
        guard value.ok, value.authenticated, value.auth_type == "local_studio_session",
              !value.account_id.isEmpty, value.account.id == value.account_id,
              value.session_id == bearer,
              accountID.map({ $0 == value.account_id }) ?? true
        else { throw StudioError.authorityMismatch }
        return value
    }
    public func context(_ session: NativeSession) async throws -> StudioContext {
        try ensureOrigin(session)
        return try await context(bearer: session.bearer, accountID: session.accountID)
    }
    public func publicConfig() async throws -> StudioPublicConfig {
        let config = try decode(StudioPublicConfig.self, from: await send("/api/public-config"))
        guard config.ok, config.schema == "agentsam.public-config.v1", config.app_id == "local-studio",
              let configuredOrigin = config.origin, try StudioOrigin(configuredOrigin) == origin
        else { throw StudioError.authorityMismatch }
        if let providers = config.native_oauth_providers {
            guard providers.count <= 32, Set(providers.map(\.id)).count == providers.count else { throw StudioError.invalidResponse }
        }
        return config
    }
    public func connections(_ session: NativeSession) async throws -> StudioConnections {
        try ensureOrigin(session)
        let response = try await send("/api/connections", bearer: session.bearer, accountID: session.accountID)
        let value = try decode(StudioConnections.self, from: response)
        guard value.ok else { throw StudioError.invalidResponse }
        if let owner = value.account_id, owner != session.accountID { throw StudioError.authorityMismatch }
        return value
    }
    public func pluginCatalog(_ session: NativeSession) async throws -> StudioPluginCatalog {
        try ensureOrigin(session)
        let response = try await send("/api/plugins/catalog", bearer: session.bearer, accountID: session.accountID)
        let value = try decode(StudioPluginCatalog.self, from: response)
        guard value.ok != false, Set(value.platformPlugins.map(\.id)).count == value.platformPlugins.count
        else { throw StudioError.invalidResponse }
        if let owner = value.account_id, owner != session.accountID { throw StudioError.authorityMismatch }
        return value
    }
    private struct OAuthStartResponse: Decodable { let ok: Bool; let authorize_url: String }
    private struct InstallResponse: Decodable { let ok: Bool; let pluginId: String }
    /// Registry-defined, explicit user-initiated flows; the server selects
    /// scopes/redirects and validates account-owned plugin IDs. Never send
    /// the native session to the authorization URL.
    public func beginConnection(_ session: NativeSession, plugin: StudioPlatformPlugin,
                                existing: StudioInstalledPlugin? = nil) async throws -> StudioOAuthStart {
        try ensureOrigin(session)
        guard plugin.connectable == true else { throw StudioError.invalidRoute }
        if plugin.kind != "mcp" || plugin.provider == "cloudflare" {
            guard StudioOAuthStart.validProvider(plugin.provider) else { throw StudioError.invalidRoute }
        }
        if let existing {
            guard existing.plugin_key == plugin.pluginKey, existing.provider_key == plugin.provider else { throw StudioError.authorityMismatch }
        }
        let response: StudioHTTPResponse
        var callbackProvider = plugin.provider
        if plugin.provider == "cloudflare" {
            guard StudioOAuthStart.validPluginKey(plugin.pluginKey) else { throw StudioError.invalidRoute }
            var query = [URLQueryItem(name: "return_to", value: try StudioOAuthStart.returnURL(provider: "cloudflare"))]
            if plugin.pluginKey != "cloudflare" { query.append(.init(name: "packs", value: plugin.pluginKey)) }
            if let ref = existing?.connection_ref, ref.hasPrefix("cloudflare:") {
                let id = String(ref.dropFirst("cloudflare:".count))
                guard id.range(of: "^[a-fA-F0-9]{32}$", options: .regularExpression) != nil else { throw StudioError.invalidRoute }
                query.append(.init(name: "connection_id", value: id))
            }
            response = try await send("/api/connections/cloudflare/start", query: query, bearer: session.bearer, accountID: session.accountID)
        } else if plugin.kind == "oauth" {
            let id = existing?.id ?? plugin.id
            guard StudioOAuthStart.validPluginID(id, registered: true) else { throw StudioError.invalidRoute }
            var body = ["return_to": try StudioOAuthStart.returnURL(provider: plugin.provider)]
            if let ref = existing?.connection_ref, !ref.isEmpty { body["connection_id"] = ref }
            response = try await send("/api/work/connect/plugins/" + id + "/start", method: "POST",
                bearer: session.bearer, accountID: session.accountID, body: JSONEncoder().encode(body))
        } else if plugin.kind == "mcp" {
            let id: String
            if let existing { id = existing.id }
            else {
                guard StudioOAuthStart.validPluginKey(plugin.pluginKey) else { throw StudioError.invalidRoute }
                let install = try await send("/api/plugins/install", method: "POST", bearer: session.bearer, accountID: session.accountID,
                    body: JSONEncoder().encode(["plugin_key":plugin.pluginKey]))
                let result = try decode(InstallResponse.self, from: install)
                guard result.ok else { throw StudioError.invalidResponse }
                id = result.pluginId
            }
            guard StudioOAuthStart.validPluginID(id) else { throw StudioError.invalidRoute }
            callbackProvider = "mcp"
            // Read-only consent ceiling by default. Write grants need a
            // separate explicitly designed approval surface, never implicit.
            response = try await send("/api/plugins/" + id + "/oauth/start", method: "POST",
                bearer: session.bearer, accountID: session.accountID,
                body: JSONEncoder().encode(["allow_writes":false, "desktop":true]))
        } else { throw StudioError.invalidRoute }
        let started = try decode(OAuthStartResponse.self, from: response)
        guard started.ok else { throw StudioError.invalidResponse }
        return StudioOAuthStart(authorizeURL: try StudioOAuthStart.validateAuthorizeURL(started.authorize_url),
                                callbackProvider: callbackProvider, name: plugin.name)
    }

    private struct MutationReceipt: Decodable { let ok: Bool }
    public func changeCloudflareAccount(_ session: NativeSession, accountID: String, disconnect: Bool) async throws {
        try ensureOrigin(session)
        guard accountID.range(of: "^[a-fA-F0-9]{32}$", options: .regularExpression) != nil else { throw StudioError.invalidRoute }
        let path = "/api/connections/cloudflare/" + (disconnect ? "disconnect" : "select")
        let response = try await send(path, method: "POST", bearer: session.bearer, accountID: session.accountID,
            body: JSONEncoder().encode(["account_id":accountID, "connection_id":accountID]))
        guard try decode(MutationReceipt.self, from: response).ok else { throw StudioError.invalidResponse }
    }
    public func disconnectPlugin(_ session: NativeSession, plugin: StudioInstalledPlugin) async throws {
        try ensureOrigin(session)
        guard plugin.supportsTargetedDisconnect else { throw StudioError.invalidRoute }
        let path: String
        let body: [String:String]
        if plugin.plugin_kind == "mcp" {
            path = "/api/plugins/" + plugin.id + "/oauth/disconnect"
            body = [:]
        } else {
            guard let ref = plugin.connection_ref, ref.utf8.count <= 512 else { throw StudioError.invalidRoute }
            path = plugin.provider_key == "google_gmail" ? "/api/work/gmail/disconnect" :
                "/api/work/connect/" + plugin.provider_key + "/disconnect"
            body = ["connection_id":ref]
        }
        let response = try await send(path, method: "POST", bearer: session.bearer, accountID: session.accountID,
                                      body: JSONEncoder().encode(body))
        guard try decode(MutationReceipt.self, from: response).ok else { throw StudioError.invalidResponse }
    }

    public func completeLogin(_ pending: NativeLoginRequest, callback: URL) async throws -> NativeSession {
        guard pending.url.host == origin.url.host, pending.url.port == origin.url.port,
              pending.url.scheme == origin.url.scheme else { throw StudioError.authorityMismatch }
        let body = try pending.exchangeBody(callback: callback)
        let response = try await send("/api/oauth/native/exchange", method: "POST", body: body)
        let login = try decode(NativeLoginResponse.self, from: response)
        guard login.ok, !login.session_id.isEmpty else { throw StudioError.authenticationRequired }
        let checked = try await context(bearer: login.session_id, accountID: login.account_id)
        return NativeSession(origin: origin, accountID: checked.account_id, bearer: login.session_id)
    }
    public func sessions(_ session: NativeSession, previousPage: StudioSessionPage? = nil) async throws -> StudioSessionPage {
        try ensureOrigin(session)
        var query = [URLQueryItem(name: "limit", value: "50")]
        if let previousPage {
            guard previousPage.account_id == session.accountID else { throw StudioError.authorityMismatch }
            guard let cursor = previousPage.next_cursor else { throw StudioError.invalidRoute }
            query += [.init(name: "until", value: String(previousPage.until)),
                      .init(name: "cursor_updated_at", value: String(cursor.updated_at)),
                      .init(name: "cursor_id", value: cursor.id)]
        }
        let response = try await send("/api/sdk/sessions", query: query, bearer: session.bearer, accountID: session.accountID)
        let page = try decode(StudioSessionPage.self, from: response)
        guard page.ok, page.account_id == session.accountID,
              page.sessions.allSatisfy({ $0.account_id == session.accountID }) else { throw StudioError.authorityMismatch }
        return page
    }
    private func sessionPath(_ id: String) throws -> String {
        guard !id.isEmpty, id.count <= 256, id != ".", id != "..", !id.contains("/"),
              let safe = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_")))
        else { throw StudioError.invalidRoute }
        return "/api/sdk/sessions/" + safe
    }
    private struct SingleSession: Decodable { let ok: Bool; let session: StudioSession }
    private func version(_ response: StudioHTTPResponse, account: String, id: String) throws -> StudioSessionVersion {
        let value = try decode(SingleSession.self, from: response)
        guard value.ok, value.session.account_id == account, value.session.id == id else { throw StudioError.authorityMismatch }
        guard let etag = response.etag, !etag.isEmpty else { throw StudioError.invalidResponse }
        return .init(session: value.session, etag: etag)
    }
    public func sessionDetail(_ session: NativeSession, id: String) async throws -> StudioSessionVersion {
        try ensureOrigin(session)
        let response = try await send(sessionPath(id), bearer: session.bearer, accountID: session.accountID)
        return try version(response, account: session.accountID, id: id)
    }
    public func rename(_ session: NativeSession, version: StudioSessionVersion, title: String) async throws -> StudioSessionVersion {
        try ensureOrigin(session)
        guard version.session.account_id == session.accountID else { throw StudioError.authorityMismatch }
        guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, title.utf16.count <= 160 else { throw StudioError.invalidRoute }
        let body = try JSONEncoder().encode(["title": title])
        let response = try await send(sessionPath(version.session.id), method: "PATCH", bearer: session.bearer,
                                      accountID: session.accountID, body: body, etag: version.etag)
        return try self.version(response, account: session.accountID, id: version.session.id)
    }
    /// Read the existing account-owned R2 transcript projection. Unlike SDK
    /// metadata, the transcript route reports missing storage as recoverable.
    public func transcript(_ session: NativeSession, id: String) async throws -> StudioChatTranscript {
        try ensureOrigin(session)
        guard id.range(of: "^[a-zA-Z0-9_-]{1,128}$", options: .regularExpression) != nil else { throw StudioError.invalidRoute }
        let response = try await send("/api/studio/chats/" + id + "/messages", bearer: session.bearer, accountID: session.accountID)
        let value = try decode(StudioChatTranscript.self, from: response)
        guard ["archive", "unavailable"].contains(value.source),
              value.source != "unavailable" || value.messages.isEmpty
        else { throw StudioError.invalidResponse }
        return value
    }
    public func machines(_ session: NativeSession) async throws -> StudioMachineInventory {
        try ensureOrigin(session)
        let response = try await send("/api/machines", bearer: session.bearer, accountID: session.accountID)
        let value = try decode(StudioMachineInventory.self, from: response)
        guard value.ok, value.accountId == session.accountID else { throw StudioError.authorityMismatch }
        return value
    }
    public func terminals(_ session: NativeSession) async throws -> StudioTerminalInventory {
        try ensureOrigin(session)
        let response = try await send("/api/agent/terminal/sessions", bearer: session.bearer, accountID: session.accountID)
        let value = try decode(StudioTerminalInventory.self, from: response)
        guard value.ok, value.sessions.allSatisfy({ $0.account_id == session.accountID }) else { throw StudioError.authorityMismatch }
        return value
    }
    public func pendingApprovals(_ session: NativeSession) async throws -> [StudioPendingApproval] {
        try ensureOrigin(session)
        let response = try await send("/api/agent-control/v1/approvals", query: [
            .init(name: "status", value: "pending"), .init(name: "limit", value: "100")
        ], bearer: session.bearer, accountID: session.accountID)
        let value = try decode([StudioPendingApproval].self, from: response)
        guard value.count <= 100, value.allSatisfy({ $0.accountId == session.accountID && $0.status == "pending" }),
              Set(value.map(\.id)).count == value.count else { throw StudioError.authorityMismatch }
        return value
    }
    public func logout(_ session: NativeSession) async throws {
        try ensureOrigin(session)
        _ = try await send("/api/auth/logout", method: "POST", bearer: session.bearer, accountID: session.accountID)
    }
}
