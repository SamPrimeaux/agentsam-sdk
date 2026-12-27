import Foundation
import Security
import CryptoKit

public struct StudioOrigin: Hashable, Codable, Sendable {
    public let url: URL

    public init(_ address: String) throws {
        guard var parts = URLComponents(string: address.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil, parts.path.isEmpty || parts.path == "/",
              parts.scheme?.lowercased() == "https"
        else { throw StudioError.invalidOrigin }
        parts.scheme = "https"
        parts.host = host.lowercased()
        parts.path = ""
        if parts.port == 443 { parts.port = nil }
        guard let url = parts.url else { throw StudioError.invalidOrigin }
        self.url = url
    }

    public init(from decoder: Decoder) throws {
        try self.init(decoder.singleValueContainer().decode(String.self))
    }
    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(url.absoluteString)
    }

    internal func endpoint(_ path: String, query: [URLQueryItem] = []) throws -> URL {
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        parts?.percentEncodedPath = path
        parts?.queryItems = query.isEmpty ? nil : query
        guard let address = parts?.url else { throw StudioError.invalidRoute }
        return address
    }
}

public enum StudioError: LocalizedError, Equatable, Sendable {
    case invalidOrigin, invalidRoute, invalidResponse, authorityMismatch, authenticationRequired, accessDenied, sessionChanged
    case invalidCallback, cancelled, storage(OSStatus), server(Int), unavailable

    public var errorDescription: String? {
        switch self {
        case .invalidOrigin: return "Enter an HTTPS AgentSam installation origin, without a path or credentials."
        case .invalidRoute: return "The resource identifier is not valid."
        case .invalidResponse: return "AgentSam returned an unexpected response. Try again or contact the installation administrator."
        case .authorityMismatch: return "The installation returned a different account or identity. No data from this response was accepted."
        case .authenticationRequired: return "Your session has expired. Sign in again."
        case .accessDenied: return "Your account does not have access to this resource."
        case .sessionChanged: return "The conversation changed on another device. Refresh and try again."
        case .invalidCallback: return "Sign-in could not be verified. Start a new sign-in."
        case .cancelled: return "Sign-in was cancelled."
        case .storage: return "The secure credential store is unavailable. Sign in again after unlocking the device."
        case .server(let code): return "AgentSam returned HTTP \(code). Try again."
        case .unavailable: return "Could not reach AgentSam. Check your connection and try again."
        }
    }
}

public struct NativeSession: Codable, Equatable, Sendable {
    public let origin: StudioOrigin
    public let accountID: String
    // Host-issued native auth_sessions bearer, not a provider credential,
    // account API key or device/bridge key.
    internal let bearer: String

    internal init(origin: StudioOrigin, accountID: String, bearer: String) {
        self.origin = origin
        self.accountID = accountID
        self.bearer = bearer
    }
}

public protocol NativeSessionStore: Sendable {
    func load(for origin: StudioOrigin) throws -> NativeSession?
    func save(_ session: NativeSession) throws
    func remove(for origin: StudioOrigin) throws
}

/// Only host-issued interactive sessions live here. Device signing material
/// remains owned by the existing AgentSam native helper.
public struct KeychainSessionStore: NativeSessionStore {
    public init() {}
    private func query(_ origin: StudioOrigin) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "AgentSam.LocalStudio.NativeSession",
         kSecAttrAccount as String: origin.url.absoluteString,
         kSecAttrSynchronizable as String: false,
         kSecUseDataProtectionKeychain as String: true]
    }

    public func load(for origin: StudioOrigin) throws -> NativeSession? {
        var request = query(origin)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else { throw StudioError.storage(status) }
        let session = try JSONDecoder().decode(NativeSession.self, from: data)
        guard session.origin == origin, !session.accountID.isEmpty, !session.bearer.isEmpty else { throw StudioError.authorityMismatch }
        return session
    }

    public func save(_ session: NativeSession) throws {
        let data = try JSONEncoder().encode(session)
        let attributes = [kSecValueData as String: data]
        var status = SecItemUpdate(query(session.origin) as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var item = query(session.origin)
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            status = SecItemAdd(item as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw StudioError.storage(status) }
    }

    public func remove(for origin: StudioOrigin) throws {
        let status = SecItemDelete(query(origin) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw StudioError.storage(status) }
    }
}

public enum StudioLoginProvider: String, CaseIterable, Identifiable, Sendable {
    case google, github, cloudflare, inneranimalmedia
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .google: return "Google"
        case .github: return "GitHub"
        case .cloudflare: return "Cloudflare"
        case .inneranimalmedia: return "Inner Animal Media"
        }
    }
}

/// Reuse Identity's existing single-use native handoff with PKCE.
public struct NativeLoginRequest: Sendable {
    public static let callbackScheme = "agentsamstudio"
    public static let callbackAddress = "agentsamstudio://auth/callback"
    public let url: URL
    private let verifier: String
    private let state: String

    public init(origin: StudioOrigin, provider: StudioLoginProvider) throws {
        func random() throws -> String {
            var bytes = [UInt8](repeating: 0, count: 32)
            guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw StudioError.unavailable }
            return Self.base64URL(Data(bytes))
        }
        try self.init(origin: origin, provider: provider, verifier: random(), state: random())
    }

    internal init(origin: StudioOrigin, provider: StudioLoginProvider, verifier: String, state: String) throws {
        guard verifier.count == 43, state.count == 43,
              verifier.allSatisfy({ Self.pkceAlphabet.contains($0) }),
              state.allSatisfy({ Self.pkceAlphabet.contains($0) })
        else { throw StudioError.invalidCallback }
        self.verifier = verifier
        self.state = state
        let challenge = Self.base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
        var redirect = URLComponents(string: Self.callbackAddress)!
        redirect.queryItems = [URLQueryItem(name: "state", value: state)]
        self.url = try origin.endpoint("/api/oauth/\(provider.rawValue)/start", query: [
            .init(name: "client", value: "native"),
            .init(name: "native_challenge", value: challenge),
            .init(name: "native_redirect", value: redirect.url!.absoluteString),
            .init(name: "auth_method", value: "oauth"),
            .init(name: "app_id", value: "local-studio"),
            .init(name: "client_id", value: "local-studio-native"),
        ])
    }

    private static let pkceAlphabet = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")
    private static func base64URL(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    internal func exchangeBody(callback: URL) throws -> Data {
        guard let parts = URLComponents(url: callback, resolvingAgainstBaseURL: false),
              parts.scheme == Self.callbackScheme, parts.host == "auth", parts.path == "/callback",
              parts.user == nil, parts.password == nil, parts.port == nil, parts.fragment == nil,
              let query = parts.queryItems,
              !query.contains(where: { $0.name == "error" }),
              query.filter({ $0.name == "state" }).count == 1,
              query.first(where: { $0.name == "state" })?.value == state,
              query.filter({ $0.name == "handoff" }).count == 1,
              let handoff = query.first(where: { $0.name == "handoff" })?.value,
              !handoff.isEmpty, handoff.count <= 512
        else { throw StudioError.invalidCallback }
        var input = ["handoff": handoff, "code_verifier": verifier, "auth_method": "oauth",
                     "client_id": "local-studio-native", "app_id": "local-studio"]
        if let flow = query.first(where: { $0.name == "flow_id" })?.value { input["flow_id"] = flow }
        #if os(iOS)
        input["platform"] = "ios"
        #elseif os(macOS)
        input["platform"] = "macos"
        #endif
        return try JSONEncoder().encode(input)
    }
}
