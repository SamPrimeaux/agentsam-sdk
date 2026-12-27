import Foundation
import XCTest
import SwiftProtobuf
import AgentSamProto

final class WireTests: XCTestCase {
    func testExecRequestFromNode() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "exec-request", withExtension: "pb", subdirectory: "Fixtures"))
        let req = try Agentsam_Runtime_V1_ExecRequest(serializedBytes: Data(contentsOf: url))
        XCTAssertEqual(req.command, "printf")
        XCTAssertEqual(req.args, ["hello"])
        XCTAssertEqual(req.timeoutMs, 2500)
        XCTAssertEqual(req.env["TEST"], "wire")
    }

    func testAttachFrameAndOptionalOffset() throws {
        var ref = Agentsam_Runtime_V1_PtySessionRef()
        ref.sessionID = "test-session"
        var frame = Agentsam_Runtime_V1_AttachPtyRequest()
        frame.attach = ref
        let decoded = try Agentsam_Runtime_V1_AttachPtyRequest(serializedBytes: frame.serializedData())
        XCTAssertEqual(decoded.attach.sessionID, ref.sessionID)
        var output = Agentsam_Runtime_V1_ReadPtyOutputRequest()
        XCTAssertFalse(output.hasOffset)
        output.offset = 0
        XCTAssertTrue(try Agentsam_Runtime_V1_ReadPtyOutputRequest(serializedBytes: output.serializedData()).hasOffset)
    }
}
