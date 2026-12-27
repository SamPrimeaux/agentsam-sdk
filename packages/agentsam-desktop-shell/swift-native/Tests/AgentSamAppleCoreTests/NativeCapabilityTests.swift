import XCTest
import CryptoKit
@testable import AgentSamAppleCore

final class NativeCapabilityTests: XCTestCase {
    func testActionSignatureAndReplay() async throws {
        let now = Date()
        let key = P256.Signing.PrivateKey()
        let gate = LocalApprovalGate()
        let challenge = try await gate.begin(account: "account", origin: "https://test.invalid", action: "Capture", resource: "window", now: now)
        let signed = NativeSignedApproval(challenge: challenge, signature: try key.signature(for: challenge.bytes()).rawRepresentation)
        XCTAssertTrue(signed.verify(expected: challenge, trustedPublicKey: key.publicKey.x963Representation, now: now))
        let other = try NativeApprovalChallenge(account: "account", origin: "https://test.invalid", action: "Raise", resource: "window", now: now)
        XCTAssertFalse(signed.verify(expected: other, trustedPublicKey: key.publicKey.x963Representation, now: now))
        XCTAssertFalse(signed.verify(expected: challenge, trustedPublicKey: key.publicKey.x963Representation, now: now.addingTimeInterval(121)))
        XCTAssertFalse(signed.verify(expected: challenge, trustedPublicKey: P256.Signing.PrivateKey().publicKey.x963Representation, now: now))
        try await gate.consume(signed, trustedPublicKey: key.publicKey.x963Representation, now: now)
        do { try await gate.consume(signed, trustedPublicKey: key.publicKey.x963Representation, now: now); XCTFail("Replay accepted") }
        catch {}
    }
    func testMalformedApprovalExpiryDoesNotOverflow() throws {
        let source = try NativeApprovalChallenge(account: "account", origin: "https://test.invalid", action: "Raise", resource: "window")
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: source.bytes()) as? [String: Any])
        object["issuedAt"] = Int64.min
        object["expiresAt"] = Int64.max
        let malformed = try JSONDecoder().decode(NativeApprovalChallenge.self, from: JSONSerialization.data(withJSONObject: object))
        XCTAssertFalse(malformed.isValid(at: .now))
    }
    func testCoreMLRejectsNonModelAndMissingModel() {
        XCTAssertThrowsError(try LocalCoreMLModel(url: URL(fileURLWithPath: "/nonexistent-agentsam-fixture.txt")))
        XCTAssertThrowsError(try LocalCoreMLModel(url: URL(fileURLWithPath: "/nonexistent-agentsam-fixture.mlmodel")))
    }
    func testAnonymousWidgetFreshness() throws {
        let now = Date()
        let signedOut = AgentSamWidgetStatus(observedAt: now, signedIn: false, devices: 8, activeTerminals: 4, pendingApprovals: 3)
        XCTAssertNil(signedOut.pendingApprovals)
        XCTAssertNil(signedOut.devices)
        XCTAssertTrue(signedOut.isFresh(now: now))
        XCTAssertFalse(signedOut.isFresh(now: now.addingTimeInterval(301)))
        XCTAssertEqual(try JSONDecoder().decode(AgentSamWidgetStatus.self, from: JSONEncoder().encode(signedOut)), signedOut)
    }
    func testMetalRealDispatchWhenAvailable() throws {
        #if os(macOS)
        let result = try MetalComputeProbe.double([1, -2, 3.5])
        XCTAssertEqual(result, [2, -4, 7])
        #endif
    }
    #if os(macOS)
    func testGuestRejectsInvalidResources() {
        let missing = URL(fileURLWithPath: "/nonexistent-agentsam-fixture")
        XCTAssertThrowsError(try IsolatedGuestConfiguration(kernel: missing, disk: missing, cpuCount: 100).makeValidated())
        XCTAssertThrowsError(try IsolatedGuestConfiguration(kernel: missing, disk: missing).makeValidated())
    }
    #endif
}
