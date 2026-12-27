import AgentSamAppleCore
import AuthenticationServices
import Foundation
import SwiftUI
import WidgetKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif

@MainActor
final class BrowserLogin: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var authentication: ASWebAuthenticationSession?

    func authenticate(_ request: NativeLoginRequest) async throws -> URL {
        guard authentication == nil else { throw StudioError.cancelled }
        return try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: request.url, callbackURLScheme: NativeLoginRequest.callbackScheme) { [weak self] callback, error in
                Task { @MainActor in
                    self?.authentication = nil
                    if let callback { continuation.resume(returning: callback) }
                    else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { continuation.resume(throwing: StudioError.cancelled) }
                    else { continuation.resume(throwing: StudioError.invalidCallback) }
                }
            }
            session.presentationContextProvider = self
            authentication = session
            if !session.start() {
                authentication = nil
                continuation.resume(throwing: StudioError.invalidCallback)
            }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        #if os(macOS)
        return NSApplication.shared.keyWindow ?? NSApplication.shared.windows.first ?? ASPresentationAnchor()
        #else
        return UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }.first(where: { $0.isKeyWindow }) ?? ASPresentationAnchor()
        #endif
    }
}

@MainActor
final class WorkspaceModel: ObservableObject {
    @Published private(set) var context: StudioContext?
    @Published private(set) var sessions: [StudioSession] = []
    @Published private(set) var machines: [StudioMachine] = []
    @Published private(set) var terminals: [StudioTerminalSession] = []
    @Published private(set) var approvals: [StudioPendingApproval] = []
    @Published private(set) var approvalError: String?
    @Published private(set) var refreshing = false
    @Published private(set) var signingIn = false
    @Published private(set) var loadingMore = false
    @Published private(set) var lastRefresh: Date?
    @Published private(set) var sessionError: String?
    @Published private(set) var machineError: String?
    @Published private(set) var terminalError: String?
    @Published var notice: String?
    private var page: StudioSessionPage?
    private var session: NativeSession?
    private var client: StudioClient?
    private var epoch = 0
    private var widgetStatus: AgentSamWidgetStatus?
    private let keychain: any NativeSessionStore = KeychainSessionStore()
    private let browser = BrowserLogin()
    var hasMoreSessions: Bool { page?.next_cursor != nil }
    var signedIn: Bool { context != nil && session != nil }
    var nativeAuthority: (account: String, origin: String)? {
        guard signedIn, let session else { return nil }
        return (session.accountID, session.origin.url.absoluteString)
    }

    private func clear() {
        epoch += 1
        context = nil
        session = nil
        client = nil
        page = nil
        sessions = []; machines = []; terminals = []; approvals = []; approvalError = nil
        widgetStatus = nil
        AgentSamWidgetStore()?.clear()
        WidgetCenter.shared.reloadTimelines(ofKind: "AgentSamStatus")
        sessionError = nil; machineError = nil; terminalError = nil
        lastRefresh = nil
        refreshing = false; loadingMore = false
    }

    private func authenticationFailure(_ error: Error) -> Bool {
        // Do not leave cached account data on screen if membership or session
        // validity changed. Endpoint-specific access denial is handled locally.
        guard let error = error as? StudioError else { return false }
        return [.authenticationRequired, .authorityMismatch].contains(error)
    }

    func restore(origin address: String) async {
        guard !address.isEmpty, !signedIn, !signingIn else { return }
        signingIn = true
        defer { signingIn = false }
        do {
            let origin = try StudioOrigin(address)
            guard let stored = try keychain.load(for: origin) else { return }
            let client = StudioClient(origin: origin)
            let checked = try await client.context(stored)
            session = stored; self.client = client; context = checked
            notice = nil
            await refresh()
        } catch {
            clear()
            notice = error.localizedDescription
        }
    }

    func signIn(address: String, provider: StudioLoginProvider) async {
        guard !signingIn else { return }
        signingIn = true
        defer { signingIn = false }
        clear()
        notice = nil
        do {
            let origin = try StudioOrigin(address)
            let client = StudioClient(origin: origin)
            let pending = try NativeLoginRequest(origin: origin, provider: provider)
            let callback = try await browser.authenticate(pending)
            let accepted = try await client.completeLogin(pending, callback: callback)
            let checked = try await client.context(accepted)
            // Only cache a server-verified session; Keychain failure is a
            // visible sign-in failure, never a plaintext disk fallback.
            try keychain.save(accepted)
            session = accepted; self.client = client; context = checked
            await refresh()
        } catch {
            clear()
            notice = error.localizedDescription
        }
    }

    func signOut() async {
        guard let session, let client else { return }
        clear()
        var errors: [String] = []
        do { try keychain.remove(for: session.origin) }
        catch { errors.append(error.localizedDescription) }
        do { try await client.logout(session) }
        catch { errors.append(error.localizedDescription) }
        notice = errors.isEmpty ? nil : "Sign-out could not be fully verified: " + errors.joined(separator: " ")
    }

    private nonisolated static func capture<T: Sendable>(_ operation: @Sendable () async throws -> T) async -> Result<T, Error> {
        do { return .success(try await operation()) }
        catch { return .failure(error) }
    }

    func refresh() async {
        guard let session, let client, !refreshing, !loadingMore else { return }
        let current = epoch
        refreshing = true
        defer { if current == epoch { refreshing = false } }
        do {
            let checked = try await client.context(session)
            guard current == epoch, !Task.isCancelled else { return }
            context = checked
        } catch {
            guard current == epoch, !Task.isCancelled else { return }
            if authenticationFailure(error) || error as? StudioError == .accessDenied { clear() }
            notice = error.localizedDescription
            return
        }
        async let sessionResult = Self.capture { try await client.sessions(session) }
        async let machineResult = Self.capture { try await client.machines(session) }
        async let terminalResult = Self.capture { try await client.terminals(session) }
        async let approvalResult = Self.capture { try await client.pendingApprovals(session) }
        let (sessionValue, machineValue, terminalValue, approvalValue) = await (sessionResult, machineResult, terminalResult, approvalResult)
        guard current == epoch, !Task.isCancelled else { return }
        let errors: [Error] = [sessionValue.failure, machineValue.failure, terminalValue.failure, approvalValue.failure].compactMap { $0 }
        if let error = errors.first(where: authenticationFailure) {
            clear()
            notice = error.localizedDescription
            return
        }
        // Partial failures never turn stale rows into live verification.
        switch sessionValue {
        case .success(let value): page = value; sessions = value.sessions; sessionError = nil
        case .failure(let error): page = nil; sessions = []; sessionError = error.localizedDescription
        }
        switch machineValue {
        case .success(let value): machines = value.machines; machineError = nil
        case .failure(let error): machines = []; machineError = error.localizedDescription
        }
        switch terminalValue {
        case .success(let value): terminals = value.sessions; terminalError = nil
        case .failure(let error): terminals = []; terminalError = error.localizedDescription
        }
        switch approvalValue {
        case .success(let value): approvals = value; approvalError = nil
        case .failure(let error): approvals = []; approvalError = error.localizedDescription
        }
        lastRefresh = .now
        notice = nil
        publishWidgetStatus()
    }

    private func publishWidgetStatus() {
        guard let store = AgentSamWidgetStore() else { return }
        let status = AgentSamWidgetStatus(signedIn: signedIn,
            devices: machineError == nil ? machines.count : nil,
            activeTerminals: terminalError == nil ? terminals.filter { $0.status == "active" }.count : nil,
            pendingApprovals: approvalError == nil && approvals.count < 100 ? approvals.count : nil)
        if let previous = widgetStatus, previous.isFresh(), Date().timeIntervalSince(previous.observedAt) < 120,
           previous.signedIn == status.signedIn, previous.devices == status.devices,
           previous.activeTerminals == status.activeTerminals, previous.pendingApprovals == status.pendingApprovals { return }
        do {
            try store.write(status)
            widgetStatus = status
            WidgetCenter.shared.reloadTimelines(ofKind: "AgentSamStatus")
        } catch { store.clear(); widgetStatus = nil }
    }

    func loadMoreSessions() async {
        guard let session, let client, let page, page.next_cursor != nil, !refreshing, !loadingMore else { return }
        let current = epoch
        loadingMore = true
        defer { if current == epoch { loadingMore = false } }
        do {
            let result = try await client.sessions(session, previousPage: page)
            guard current == epoch else { return }
            var known = Set(sessions.map(\.id))
            sessions.append(contentsOf: result.sessions.filter { known.insert($0.id).inserted })
            self.page = result
        } catch {
            guard current == epoch else { return }
            if authenticationFailure(error) { clear(); notice = error.localizedDescription }
            else { sessionError = error.localizedDescription }
        }
    }

    func transcript(_ item: StudioSession) async throws -> StudioChatTranscript {
        guard let session, let client else { throw StudioError.authenticationRequired }
        guard item.account_id == session.accountID else { throw StudioError.authorityMismatch }
        let current = epoch
        do {
            let result = try await client.transcript(session, id: item.id)
            guard current == epoch else { throw StudioError.authenticationRequired }
            return result
        } catch {
            if current == epoch, authenticationFailure(error) { clear(); notice = error.localizedDescription }
            throw error
        }
    }

    func rename(_ item: StudioSession, title: String) async throws {
        guard let session, let client else { throw StudioError.authenticationRequired }
        let current = epoch
        let version = try await client.sessionDetail(session, id: item.id)
        guard version.session.title == item.title, version.session.updated_at == item.updated_at else { throw StudioError.sessionChanged }
        let changed = try await client.rename(session, version: version, title: title)
        if current == epoch, let index = sessions.firstIndex(where: { $0.id == item.id }) {
            sessions[index] = changed.session
        }
        await refresh()
    }
}

private extension Result {
    var failure: Failure? {
        if case .failure(let error) = self { return error }
        return nil
    }
}
