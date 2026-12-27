import Foundation
import XCTest
@testable import AgentSamAppleCore

private actor FixtureTransport: StudioHTTPTransport {
    enum Exhausted: Error { case noResponse }
    var requests: [URLRequest] = []
    var responses: [StudioHTTPResponse]
    init(_ responses: [StudioHTTPResponse]) { self.responses = responses }
    func send(_ request: URLRequest) async throws -> StudioHTTPResponse {
        requests.append(request)
        guard !responses.isEmpty else { throw Exhausted.noResponse }
        return responses.removeFirst()
    }
    func captured() -> [URLRequest] { requests }
}

private func json(_ text: String, status: Int = 200, etag: String? = nil) -> StudioHTTPResponse {
    .init(data: Data(text.utf8), status: status, etag: etag)
}

final class StudioClientTests: XCTestCase {
    private let origin = try! StudioOrigin("https://studio.example.test")
    private let verifier = String(repeating: "v", count: 43)
    private let state = String(repeating: "s", count: 43)

    private var nativeSession: NativeSession {
        .init(origin: origin, accountID: "acct_one", bearer: "fixture-session")
    }

    private var context: StudioHTTPResponse {
        json(#"{"ok":true,"authenticated":true,"auth_type":"local_studio_session","account_id":"acct_one","session_id":"fixture-session","account":{"id":"acct_one"}}"#)
    }
    private var row: String {
        #"{"conversation_id":"asess_fixture","account_id":"acct_one","title":"Design","state":"active","updated_at":1798000000}"#
    }

    func testOriginRejectsInsecureAndEmbeddedCredentials() throws {
        for invalid in ["http://studio.example.test", "https://a:b@studio.example.test", "https://studio.example.test/api", "https://studio.example.test?x=1", "https://studio.example.test#x", "file:///tmp/test"] {
            XCTAssertThrowsError(try StudioOrigin(invalid), invalid)
        }
        XCTAssertEqual(try StudioOrigin("https://STUDIO.EXAMPLE.TEST:443/"), origin)
    }

    func testNativePKCEUsesSelectedInstallationAndExistingCallback() throws {
        let pending = try NativeLoginRequest(origin: origin, provider: .github, verifier: verifier, state: state)
        let components = try XCTUnwrap(URLComponents(url: pending.url, resolvingAgainstBaseURL: false))
        XCTAssertEqual(components.host, origin.url.host)
        XCTAssertEqual(components.path, "/api/oauth/github/start")
        let values = Dictionary(uniqueKeysWithValues: components.queryItems!.map { ($0.name, $0.value!) })
        XCTAssertEqual(values["client"], "native")
        XCTAssertEqual(values["native_challenge"]?.count, 43)
        XCTAssertNotEqual(values["native_challenge"], verifier)
        XCTAssertEqual(values["native_redirect"], "agentsamstudio://auth/callback?state=" + state)
        XCTAssertFalse(pending.url.absoluteString.contains(verifier))
    }

    func testNativeCallbackRejectsCrossFlowOrDuplicateParameters() throws {
        let pending = try NativeLoginRequest(origin: origin, provider: .google, verifier: verifier, state: state)
        for callback in [
            "https://auth/callback?state=\(state)&handoff=abc",
            "agentsamstudio://connection/callback?state=\(state)&handoff=abc",
            "agentsamstudio://auth/callback?state=wrong&handoff=abc",
            "agentsamstudio://auth/callback?state=\(state)&handoff=abc&handoff=def",
            "agentsamstudio://auth/callback?state=\(state)&handoff=abc&error=denied",
        ] {
            XCTAssertThrowsError(try pending.exchangeBody(callback: URL(string: callback)!))
        }
    }

    func testLoginExchangesHandoffThenProvesCanonicalSession() async throws {
        let pending = try NativeLoginRequest(origin: origin, provider: .github, verifier: verifier, state: state)
        let transport = FixtureTransport([
            json(#"{"ok":true,"session_id":"fixture-session","account_id":"acct_one"}"#), context,
        ])
        let client = StudioClient(origin: origin, transport: transport)
        let session = try await client.completeLogin(pending, callback: URL(string: "agentsamstudio://auth/callback?state=\(state)&handoff=abc&flow_id=flow1")!)
        XCTAssertEqual(session, nativeSession)
        let requests = await transport.captured()
        XCTAssertEqual(requests.map { $0.url?.path }, ["/api/oauth/native/exchange", "/api/sdk/context"])
        XCTAssertEqual(requests[0].httpMethod, "POST")
        XCTAssertNil(requests[0].value(forHTTPHeaderField: "Authorization"))
        let input = try JSONDecoder().decode([String:String].self, from: XCTUnwrap(requests[0].httpBody))
        XCTAssertEqual(input["handoff"], "abc")
        XCTAssertEqual(input["code_verifier"], verifier)
        XCTAssertEqual(input["flow_id"], "flow1")
        XCTAssertEqual(requests[1].value(forHTTPHeaderField: "Authorization"), "Bearer fixture-session")
        XCTAssertEqual(requests[1].value(forHTTPHeaderField: "x-agentsam-account"), "acct_one")
    }

    func testContextRejectsAPIKeyAuthorityAndWrongInstallation() async throws {
        let transport = FixtureTransport([json(#"{"ok":true,"authenticated":true,"auth_type":"api_key","account_id":"acct_one","session_id":"fixture-session","account":{"id":"acct_one"}}"#)])
        let client = StudioClient(origin: origin, transport: transport)
        do { _ = try await client.context(nativeSession); XCTFail("Unexpected authority accepted") }
        catch { XCTAssertEqual(error as? StudioError, .authorityMismatch) }
        let other = StudioClient(origin: try StudioOrigin("https://other.example.test"), transport: transport)
        do { _ = try await other.context(nativeSession); XCTFail("Cross-origin bearer leak") }
        catch { XCTAssertEqual(error as? StudioError, .authorityMismatch) }
        let count = await transport.captured().count
        XCTAssertEqual(count, 1)
    }

    func testSessionPaginationPreservesUntilCursorAndAccount() async throws {
        let first = json("{\"ok\":true,\"account_id\":\"acct_one\",\"sessions\":[\(row)],\"until\":1798001000,\"next_cursor\":{\"updated_at\":1798000000,\"id\":\"asess_fixture\"}}")
        let second = json(#"{"ok":true,"account_id":"acct_one","sessions":[],"until":1798001000,"next_cursor":null}"#)
        let transport = FixtureTransport([first, second])
        let client = StudioClient(origin: origin, transport: transport)
        let page = try await client.sessions(nativeSession)
        XCTAssertEqual(page.sessions.first?.id, "asess_fixture")
        let tail = try await client.sessions(nativeSession, previousPage: page)
        XCTAssertNil(tail.next_cursor)
        let requests = await transport.captured()
        let query = URLComponents(url: requests[1].url!, resolvingAgainstBaseURL: false)!.queryItems!
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: query.map { ($0.name, $0.value!) }), ["limit":"50","until":"1798001000","cursor_updated_at":"1798000000","cursor_id":"asess_fixture"])
    }

    func testSessionRowAccountMustMatchAndConflictIsNotSilentlyOverwritten() async throws {
        let foreign = row.replacingOccurrences(of: "acct_one", with: "acct_other")
        let transport = FixtureTransport([
            json("{\"ok\":true,\"account_id\":\"acct_one\",\"sessions\":[\(foreign)],\"until\":1798001000,\"next_cursor\":null}"),
            json("{\"ok\":true,\"session\":\(row)}", etag: "\"abc\""),
            json("{}", status: 412),
        ])
        let client = StudioClient(origin: origin, transport: transport)
        do { _ = try await client.sessions(nativeSession); XCTFail("Foreign row accepted") }
        catch { XCTAssertEqual(error as? StudioError, .authorityMismatch) }
        let detail = try await client.sessionDetail(nativeSession, id: "asess_fixture")
        do { _ = try await client.rename(nativeSession, version: detail, title: "New title"); XCTFail("Conflict silently accepted") }
        catch { XCTAssertEqual(error as? StudioError, .sessionChanged) }
        let requests = await transport.captured()
        XCTAssertEqual(requests[2].httpMethod, "PATCH")
        XCTAssertEqual(requests[2].value(forHTTPHeaderField: "If-Match"), "\"abc\"")
    }

    func testDeviceStatusAndTerminalAccountEvidence() async throws {
        let devices = json(#"{"ok":true,"accountId":"acct_one","machines":[{"instanceId":"tinst_x","connectionId":"conn_x","name":"Mac","provider":"local","substrate":"host","health":"healthy","runtimeAdapter":"agentsamd","deviceStatus":{"code":"paired_not_verified","label":"Paired · not verified","verification":"not_verified","reachability":"remote"}}]}"#)
        let terminal = json(#"{"ok":true,"sessions":[{"id":"term_x","account_id":"acct_other","connection_id":"conn_x","daemon_session_id":"pty_x","status":"active"}]}"#)
        let transport = FixtureTransport([devices, terminal])
        let client = StudioClient(origin: origin, transport: transport)
        let inventory = try await client.machines(nativeSession)
        XCTAssertEqual(inventory.machines[0].observedStatus, "Paired · not verified")
        do { _ = try await client.terminals(nativeSession); XCTFail("Foreign terminal accepted") }
        catch { XCTAssertEqual(error as? StudioError, .authorityMismatch) }
    }

    func testTranscriptUsesExistingAccountScopedArchiveRouteAndPreservesUnavailableState() async throws {
        let archive = json(#"{"messages":[{"id":"msg1","role":"assistant","content":"fixture"}],"source":"archive"}"#)
        let unavailable = json(#"{"messages":[],"source":"unavailable","recoverable":true}"#)
        let transport = FixtureTransport([archive, unavailable])
        let client = StudioClient(origin: origin, transport: transport)
        let transcript = try await client.transcript(nativeSession, id: "asess_fixture")
        XCTAssertEqual(transcript.messages.first?.content, "fixture")
        let missing = try await client.transcript(nativeSession, id: "asess_fixture")
        XCTAssertEqual(missing.source, "unavailable")
        XCTAssertEqual(missing.recoverable, true)
        do {
            _ = try await client.transcript(nativeSession, id: "../foreign")
            XCTFail("Invalid path accepted")
        } catch { XCTAssertEqual(error as? StudioError, .invalidRoute) }
        let requests = await transport.captured()
        XCTAssertEqual(requests.count, 2)
        XCTAssertTrue(requests.allSatisfy { $0.url?.path == "/api/studio/chats/asess_fixture/messages" })
        XCTAssertTrue(requests.allSatisfy { $0.value(forHTTPHeaderField: "x-agentsam-account") == "acct_one" })
    }

    func testExpiredAndDeniedStayDistinct() async throws {
        let transport = FixtureTransport([json("{}", status: 401), json("{}", status: 403)])
        let client = StudioClient(origin: origin, transport: transport)
        do { _ = try await client.context(nativeSession); XCTFail("Expired session accepted") }
        catch { XCTAssertEqual(error as? StudioError, .authenticationRequired) }
        do { _ = try await client.sessions(nativeSession); XCTFail("Denied session accepted") }
        catch { XCTAssertEqual(error as? StudioError, .accessDenied) }
    }
}

extension StudioClientTests {
    func testPendingApprovalsUsesAccountScopedReadOnlyContract() async throws {
        let transport = FixtureTransport([
            json(#"[{"id":"appr_a","accountId":"acct_one","actionSummary":"Review task","riskLevel":"high","status":"pending"}]"#),
            json(#"[{"id":"appr_b","accountId":"acct_other","actionSummary":"Other account","riskLevel":"high","status":"pending"}]"#),
            json(#"[{"id":"appr_c","accountId":"acct_one","actionSummary":"Done","riskLevel":"low","status":"approved"}]"#),
        ])
        let client = StudioClient(origin: origin, transport: transport)
        let approvals = try await client.pendingApprovals(nativeSession)
        XCTAssertEqual(approvals.map(\.id), ["appr_a"])
        for _ in 0..<2 {
            do { _ = try await client.pendingApprovals(nativeSession); XCTFail("Unscoped approval accepted") }
            catch { XCTAssertEqual(error as? StudioError, .authorityMismatch) }
        }
        let requests = await transport.captured()
        XCTAssertEqual(requests.count, 3)
        for request in requests {
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.url?.path, "/api/agent-control/v1/approvals")
            XCTAssertEqual(request.value(forHTTPHeaderField: "x-agentsam-account"), "acct_one")
            let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems
            XCTAssertTrue(query?.contains(.init(name: "status", value: "pending")) == true)
        }
    }
}
