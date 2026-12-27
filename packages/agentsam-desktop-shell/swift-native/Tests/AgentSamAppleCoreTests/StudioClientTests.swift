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

extension StudioClientTests {
    private func platform(id: String = "plg_aabbccdd", key: String, provider: String, kind: String = "oauth", connectable: Bool = true) throws -> StudioPlatformPlugin {
        let obj: [String: Any] = ["id":id,"pluginKey":key,"name":key,"kind":kind,"provider":provider,
                                  "connectable":connectable,"installed":false,"enabled":false,"setupStatus":"not_installed","surface":"integration"]
        return try JSONDecoder().decode(StudioPlatformPlugin.self, from: JSONSerialization.data(withJSONObject: obj))
    }
    func testAllNativeSignInProvidersUseSeparateServerHandoffs() throws {
        XCTAssertEqual(Set(StudioLoginProvider.allCases.map(\.rawValue)), Set(["google","github","cloudflare","inneranimalmedia"]))
        for provider in StudioLoginProvider.allCases {
            let login = try NativeLoginRequest(origin: origin, provider: provider, verifier: verifier, state: state)
            XCTAssertEqual(login.url.path, "/api/oauth/" + provider.rawValue + "/start")
            XCTAssertFalse(login.url.absoluteString.contains(verifier))
            XCTAssertFalse(login.url.absoluteString.contains("client_secret"))
        }
    }
    func testPublicConfigUsesSelectedOriginWithoutBearer() async throws {
        let transport = FixtureTransport([
            json(#"{"ok":true,"schema":"agentsam.public-config.v1","app_id":"local-studio","origin":"https://studio.example.test","native_oauth_providers":[{"id":"google","label":"Google","available":true},{"id":"github","label":"GitHub","available":false}]}"#),
            json(#"{"ok":true,"schema":"agentsam.public-config.v1","app_id":"local-studio","origin":"https://other.example.test"}"#),
        ])
        let client = StudioClient(origin: origin, transport: transport)
        let config = try await client.publicConfig()
        XCTAssertEqual(config.native_oauth_providers?.map(\.available), [true,false])
        do { _ = try await client.publicConfig(); XCTFail("Different installation accepted") }
        catch { XCTAssertEqual(error as? StudioError, .authorityMismatch) }
        let requests = await transport.captured()
        XCTAssertTrue(requests.allSatisfy { $0.url?.path == "/api/public-config" && $0.value(forHTTPHeaderField:"Authorization") == nil })
    }
    func testConnectionsCatalogUsesScopedSessionAndDynamicProviders() async throws {
        let transport = FixtureTransport([
            json(#"{"ok":true,"connections":[{"provider":"cloudflare","kind":"oauth","status":"connected","display_name":"Cloudflare"},{"provider":"openai","kind":"byok","status":"configured","label":"OpenAI"}],"plugins":[],"oauth_status":{"available":true,"providers":[{"provider":"google_drive","activeCount":1,"status":"recorded"}]}}"#),
            json(#"{"ok":true,"platformPlugins":[{"id":"plg_aabbccdd","pluginKey":"future-connector","name":"Future Connector","kind":"mcp","provider":"provider_future","connectable":true,"installed":false,"enabled":false,"setupStatus":"not_installed","surface":"integration"}]}"#),
        ])
        let client = StudioClient(origin: origin, transport: transport)
        let registry = try await client.connections(nativeSession)
        let catalog = try await client.pluginCatalog(nativeSession)
        XCTAssertEqual(registry.connections.map(\.kind), ["oauth","byok"])
        XCTAssertEqual(registry.oauth_status.providers.first?.provider, "google_drive")
        XCTAssertEqual(catalog.platformPlugins.first?.pluginKey, "future-connector")
        let requests = await transport.captured()
        XCTAssertEqual(requests.map { $0.url?.path }, ["/api/connections", "/api/plugins/catalog"])
        XCTAssertTrue(requests.allSatisfy { $0.value(forHTTPHeaderField:"x-agentsam-account") == "acct_one" && $0.value(forHTTPHeaderField:"Authorization") == "Bearer fixture-session" })
    }
    func testCloudflareAndRegisteredOAuthUseCanonicalRoutes() async throws {
        let transport = FixtureTransport([
            json(#"{"ok":true,"authorize_url":"https://provider.example.test/auth?state=fixture"}"#),
            json(#"{"ok":true,"authorize_url":"https://accounts.google.com/oauth/authorize?state=fixture"}"#),
        ])
        let client = StudioClient(origin: origin, transport: transport)
        let cloudflare = try await client.beginConnection(nativeSession, plugin: platform(key:"cloudflare-r2",provider:"cloudflare"))
        XCTAssertEqual(cloudflare.callbackProvider, "cloudflare")
        let drive = try await client.beginConnection(nativeSession, plugin: platform(key:"google-drive",provider:"google_drive"))
        XCTAssertEqual(drive.callbackProvider, "google_drive")
        let requests = await transport.captured()
        XCTAssertEqual(requests[0].httpMethod, "GET")
        XCTAssertEqual(requests[0].url?.path, "/api/connections/cloudflare/start")
        XCTAssertEqual(requests[0].value(forHTTPHeaderField:"X-Agentsam-Oauth"), "json")
        let query = URLComponents(url: requests[0].url!, resolvingAgainstBaseURL: false)?.queryItems
        XCTAssertTrue(query?.contains(.init(name:"packs",value:"cloudflare-r2")) == true)
        XCTAssertFalse(requests[0].url!.absoluteString.contains("fixture-session"))
        XCTAssertEqual(requests[1].url?.path, "/api/work/connect/plugins/plg_aabbccdd/start")
        XCTAssertEqual(requests[1].httpMethod, "POST")
        let body = try JSONDecoder().decode([String:String].self, from: XCTUnwrap(requests[1].httpBody))
        XCTAssertEqual(Set(body.keys), ["return_to"])
        XCTAssertTrue(body["return_to"]!.hasPrefix("agentsamstudio://connection/callback?"))
        XCTAssertEqual(try cloudflare.validateReturn(URL(string:"agentsamstudio://connection/callback?provider=cloudflare&connection=cloudflare&result=account_selection_required")!), "account_selection_required")
        XCTAssertThrowsError(try drive.validateReturn(URL(string:"agentsamstudio://connection/callback?provider=cloudflare&result=connected")!))
    }
    func testMCPAuthorizationIsReadOnlyAndRejectsUnsafeURLs() async throws {
        let transport = FixtureTransport([
            json(#"{"ok":true,"pluginId":"plg_f00dcafe","status":"installed"}"#),
            json(#"{"ok":true,"authorize_url":"https://mcp.example.test/authorize?state=fixture"}"#),
        ])
        let client = StudioClient(origin: origin, transport: transport)
        let grant = try await client.beginConnection(nativeSession, plugin: platform(key:"future-mcp",provider:"future",kind:"mcp"))
        XCTAssertEqual(grant.callbackProvider,"mcp")
        let requests = await transport.captured()
        XCTAssertEqual(requests.map { $0.url?.path }, ["/api/plugins/install","/api/plugins/plg_f00dcafe/oauth/start"])
        let consent = try JSONDecoder().decode([String:Bool].self, from: XCTUnwrap(requests[1].httpBody))
        XCTAssertEqual(consent, ["allow_writes":false,"desktop":true])
        XCTAssertEqual(try grant.validateReturn(URL(string:"agentsamstudio://connection/callback?provider=mcp&result=connected")!), "connected")
        XCTAssertThrowsError(try grant.validateReturn(URL(string:"agentsamstudio://connection/callback?provider=mcp&result=connected&access_token=fixture")!))
        for raw in ["http://provider.example.test/auth","https://name:secret@provider.example.test/auth","https://provider.example.test/auth#secret","file:///tmp/a"] {
            XCTAssertThrowsError(try StudioOAuthStart.validateAuthorizeURL(raw))
        }
        let disabled = try platform(key:"disabled",provider:"future",connectable:false)
        do { _ = try await client.beginConnection(nativeSession,plugin:disabled); XCTFail("Disabled plugin started") }
        catch { XCTAssertEqual(error as? StudioError,.invalidRoute) }
        let count = await transport.captured().count
        XCTAssertEqual(count,2)
    }
    func testGmailAndGitHubCallbackVariantsAreNavigationOnly() throws {
        let auth = URL(string:"https://provider.example.test/authorize")!
        let gmail = StudioOAuthStart(authorizeURL:auth,callbackProvider:"google_gmail",name:"Gmail")
        let github = StudioOAuthStart(authorizeURL:auth,callbackProvider:"github",name:"GitHub")
        XCTAssertEqual(try gmail.validateReturn(URL(string:"agentsamstudio://connection/callback?provider=google_gmail&gmail=connected")!),"connected")
        XCTAssertEqual(try github.validateReturn(URL(string:"agentsamstudio://connection/callback?provider=github&result=verification_required")!),"verification_required")
        XCTAssertThrowsError(try github.validateReturn(URL(string:"agentsamstudio://connection/callback?provider=github&gmail=connected")!))
        XCTAssertThrowsError(try gmail.validateReturn(URL(string:"agentsamstudio://connection/callback?provider=google_gmail&provider=github&gmail=connected")!))
    }
}

extension StudioClientTests {
    func testCloudflareAccountSelectionAndDisconnectAreTargeted() async throws {
        let transport = FixtureTransport([json(#"{"ok":true}"#),json(#"{"ok":true}"#)])
        let client = StudioClient(origin: origin, transport: transport)
        let accountID = String(repeating:"a",count:32)
        try await client.changeCloudflareAccount(nativeSession,accountID:accountID,disconnect:false)
        try await client.changeCloudflareAccount(nativeSession,accountID:accountID,disconnect:true)
        do { try await client.changeCloudflareAccount(nativeSession,accountID:"",disconnect:true); XCTFail("Untargeted disconnect") }
        catch { XCTAssertEqual(error as? StudioError,.invalidRoute) }
        let requests = await transport.captured()
        XCTAssertEqual(requests.map { $0.url?.path }, ["/api/connections/cloudflare/select","/api/connections/cloudflare/disconnect"])
        for request in requests {
            XCTAssertEqual(try JSONDecoder().decode([String:String].self,from:XCTUnwrap(request.httpBody)),
                           ["account_id":accountID,"connection_id":accountID])
        }
    }

    func testDisconnectUsesExactProviderGrantAndNeverAnUnscopedCloudflareGrant() async throws {
        let transport = FixtureTransport([json(#"{"ok":true}"#),json(#"{"ok":true}"#)])
        let client = StudioClient(origin: origin, transport: transport)
        func record(_ provider: String, kind: String = "oauth", ref: String?) throws -> StudioInstalledPlugin {
            var obj:[String:Any] = ["id":"plg_aabbccdd","plugin_key":"fixture","provider_key":provider,
                "installation_key":"catalog-v1","plugin_kind":kind,"auth_type":"oauth","display_name":"Fixture",
                "setup_status":"connected","health_status":"unknown"]
            if let ref { obj["connection_ref"] = ref }
            return try JSONDecoder().decode(StudioInstalledPlugin.self,from:JSONSerialization.data(withJSONObject:obj))
        }
        try await client.disconnectPlugin(nativeSession,plugin:record("google_gmail",ref:"google_gmail:abc"))
        try await client.disconnectPlugin(nativeSession,plugin:record("custom",kind:"mcp",ref:nil))
        do { try await client.disconnectPlugin(nativeSession,plugin:record("cloudflare",ref:nil)); XCTFail("Untargeted Cloudflare disconnect") }
        catch { XCTAssertEqual(error as? StudioError,.invalidRoute) }
        let requests = await transport.captured()
        XCTAssertEqual(requests.map { $0.url?.path }, ["/api/work/gmail/disconnect","/api/plugins/plg_aabbccdd/oauth/disconnect"])
        XCTAssertEqual(try JSONDecoder().decode([String:String].self,from:XCTUnwrap(requests[0].httpBody)),["connection_id":"google_gmail:abc"])
    }
}

extension StudioClientTests {
    func testConnectionRegistryRejectsMismatchedAccountEcho() async throws {
        let transport = FixtureTransport([
            json(#"{"ok":true,"account_id":"acct_other","connections":[],"plugins":[],"oauth_status":{"available":true,"providers":[]}}"#),
            json(#"{"ok":true,"account_id":"acct_other","platformPlugins":[]}"#),
        ])
        let client = StudioClient(origin: origin, transport: transport)
        do { _ = try await client.connections(nativeSession); XCTFail("Wrong account inventory accepted") }
        catch { XCTAssertEqual(error as? StudioError,.authorityMismatch) }
        do { _ = try await client.pluginCatalog(nativeSession); XCTFail("Wrong account catalog accepted") }
        catch { XCTAssertEqual(error as? StudioError,.authorityMismatch) }
    }
}
