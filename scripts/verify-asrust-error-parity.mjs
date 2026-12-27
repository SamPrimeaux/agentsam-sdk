/**
 * Cross-repository contract gate; supply an ASRust checkout whose pinned Buf
 * outputs have been built and a binary from its error_fixture Rust example.
 * No service credentials, deployment, or external registry dependency.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ASRUST_KMS_CODE_REASON, ERROR_REASON_POLICY, GRPC_STATUS, classifyAsrustFailure } from '../packages/agentsam-errors/src/index.js';
import { encodeErrorDetail, decodeErrorDetail, errorsPb } from '../src/knowledge/service/grpc-codec.js';

const [checkout, binaryPath] = process.argv.slice(2);
if (!checkout || !binaryPath) throw new Error('Usage: node scripts/verify-asrust-error-parity.mjs <asrust-checkout> <Rust binary fixture>');
const pkg = resolve(checkout, 'packages/asrust-proto-ts');
const { errorsPb: asrust } = await import(pathToFileURL(join(pkg, 'dist/index.js')).href);
const require = createRequire(join(pkg, 'package.json'));
const { fromBinary } = require('@bufbuild/protobuf');
const codes = Object.entries(asrust.KmsErrorCode).filter(([, n]) => Number.isInteger(n) && n > 0);
assert.equal(codes.length, Object.keys(ASRUST_KMS_CODE_REASON).length);
for (const [symbol, n] of codes) {
  assert.equal(ASRUST_KMS_CODE_REASON[n], 'kms_' + symbol.toLowerCase());
  assert.notEqual(ERROR_REASON_POLICY[ASRUST_KMS_CODE_REASON[n]].code, 'OK');
}
const decoded = fromBinary(asrust.KmsErrorSchema, readFileSync(binaryPath));
const classified = classifyAsrustFailure(decoded);
assert.equal(classified.reason, ASRUST_KMS_CODE_REASON[decoded.code]);
assert.equal(classified.grpc_status, decoded.grpcStatus);
assert.equal(classified.grpc_status, GRPC_STATUS[classified.code]);
assert.equal(classified.fallback.allowed, false);
assert.equal(classified.retryable, false);
const rpc = errorsPb.ErrorDetail.deserializeBinary(encodeErrorDetail(classified).serializeBinary());
assert.equal(rpc.getAsrustKms().getWireCode(), decoded.code);
assert.deepEqual(decodeErrorDetail(rpc), classified);
console.log('ASRust protobuf → SDK catalog → binary gRPC ErrorDetail: ' + codes.length + ' code mappings and Rust fixture verified.');
