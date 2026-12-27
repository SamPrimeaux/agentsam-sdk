import XCTest
@testable import AgentSamRCHelperCore

final class ProtocolTests: XCTestCase {
    func testAllowlistIsExact() {
        XCTAssertEqual(HelperCommand.allowlist, [
            "key.ensure", "key.sign", "key.status",
            "service.register", "service.status", "service.unregister",
            "power.hold", "power.release", "platform.status",
        ])
    }

    func testParseAcceptsAllowlistedCommands() {
        let request = HelperRequest.parse(
            line: #"{"v":1,"id":"r1","command":"key.status"}"#)
        XCTAssertEqual(request?.command, "key.status")
        XCTAssertEqual(request?.id, "r1")
    }

    func testParseRejectsUnknownCommandAndVersion() {
        XCTAssertNil(HelperRequest.parse(
            line: #"{"v":1,"id":"r1","command":"key.export"}"#))
        XCTAssertNil(HelperRequest.parse(
            line: #"{"v":2,"id":"r1","command":"key.status"}"#))
        XCTAssertNil(HelperRequest.parse(line: "not json"))
    }

    func testSignRequiresBoundedBase64URLPayload() {
        XCTAssertNil(HelperRequest.parse(
            line: #"{"v":1,"id":"r1","command":"key.sign"}"#))
        XCTAssertNotNil(HelperRequest.parse(
            line: #"{"v":1,"id":"r1","command":"key.sign","payload":"aGVsbG8"}"#))
    }

    func testPowerRequiresHoldId() {
        XCTAssertNil(HelperRequest.parse(
            line: #"{"v":1,"id":"r1","command":"power.hold"}"#))
        XCTAssertNotNil(HelperRequest.parse(
            line: #"{"v":1,"id":"r1","command":"power.hold","holdId":"session-1"}"#))
    }

    func testPowerLeaseBoundedAndOnlyForHold() {
        XCTAssertEqual(HelperRequest.parse(line: #"{"v":1,"id":"r1","command":"power.hold","holdId":"s","ttlSeconds":5}"#)?.ttlSeconds, 5)
        XCTAssertNil(HelperRequest.parse(line: #"{"v":1,"id":"r1","command":"power.hold","holdId":"s","ttlSeconds":3601}"#))
        XCTAssertNil(HelperRequest.parse(line: #"{"v":1,"id":"r1","command":"power.hold","holdId":"s","ttlSeconds":0}"#))
        XCTAssertNil(HelperRequest.parse(line: #"{"v":1,"id":"r1","command":"power.release","holdId":"s","ttlSeconds":5}"#))
    }

    func testResponseLineRoundTripsVocabulary() throws {
        var response = HelperResponse(id: "r1", ok: true, command: "key.status")
        response.storageClass = .secureEnclave
        response.serviceStatus = .requiresApproval
        response.signingIdentity = .adHoc
        let line = try XCTUnwrap(response.line())
        XCTAssertTrue(line.contains(#""storageClass":"secure_enclave""#))
        XCTAssertTrue(line.contains(#""serviceStatus":"requires_approval""#))
        XCTAssertTrue(line.contains(#""signingIdentity":"ad_hoc""#))
    }

    func testPlatformStatusIsReadOnlyAndProcessScoped() throws {
        XCTAssertNotNil(HelperRequest.parse(line: #"{"v":1,"id":"r1","command":"platform.status"}"#))
        var response = HelperResponse(id: "r1", ok: true, command: "platform.status")
        response.platformStatus = ["permissionScope": "rc_helper_process", "screenCapturePreflight": "not_granted"]
        let line = try XCTUnwrap(response.line())
        XCTAssertTrue(line.contains("rc_helper_process"))
        XCTAssertTrue(line.contains("not_granted"))
        XCTAssertFalse(line.contains("signature"))
    }

    func testJWKEncodingAndThumbprintInput() {
        var x963 = Data([0x04])
        x963 += Data(repeating: 0x01, count: 32)
        x963 += Data(repeating: 0x02, count: 32)
        let jwk = P256PublicKey.jwkJSON(x963Representation: x963)
        XCTAssertNotNil(jwk)
        XCTAssertTrue(jwk?.contains(#""crv":"P-256""#) ?? false)
        XCTAssertTrue(jwk?.contains(#""kty":"EC""#) ?? false)
        // No private material member, ever.
        XCTAssertFalse(jwk?.contains(#""d":"#) ?? true)
        XCTAssertEqual(
            P256PublicKey.thumbprintInput(x963Representation: x963), jwk)
        XCTAssertNil(P256PublicKey.jwkJSON(x963Representation: Data([0x04, 0x01])))
    }

    func testBase64URLRoundTrip() {
        let data = Data([0xFB, 0xFF, 0x00, 0x10])
        XCTAssertEqual(Base64URL.decode(Base64URL.encode(data)), data)
        XCTAssertFalse(Base64URL.encode(data).contains("="))
    }
}
