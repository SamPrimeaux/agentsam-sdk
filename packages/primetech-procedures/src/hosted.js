/** Worker-compatible procedure orchestration. A procedure is callable only when
 * the host supplies an actual operation binding. Node filesystem and process
 * execution are never silently substituted for an authorized project runtime. */
import assembly from '../procedures/arch.assembly.calculate/procedure.json' with { type: 'json' };
import preflight from '../procedures/media.asset.preflight/procedure.json' with { type: 'json' };
import { isObject, stableStringify, validateValue } from './portable-validation.js';

const manifests = new Map([assembly, preflight].map(manifest => [manifest.id + '@' + manifest.version, manifest]));
const bytes = value => new TextEncoder().encode(value);
async function digest(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(value))), byte => byte.toString(16).padStart(2, '0')).join('');
}
function failure(code) { const error = new Error(code); error.code = code; throw error; }
function operationOf(manifest) { return manifest.runtime.kind === 'native_tool' ? manifest.runtime.tool_key : manifest.runtime.operation; }
export function hostedPrimeTechProcedures(operations = {}) {
  return [...manifests.values()].filter(manifest => typeof operations[operationOf(manifest)] === 'function')
    .map(({id,version,effect}) => ({id,version,effect}));
}

export function createHostedPrimeTechExecutor({ operations = {}, bucket, accountId, now = Date.now } = {}) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(accountId || '')) failure('primetech_authenticated_account_required');
  if (!bucket?.put) failure('primetech_receipt_storage_unavailable');
  return async input => {
    if (!isObject(input) || Object.keys(input).some(key => !['id','version','input'].includes(key)) ||
        typeof input.id !== 'string' || typeof input.version !== 'string' || !isObject(input.input)) failure('primetech_procedure_input_invalid');
    const manifest = manifests.get(input.id + '@' + input.version);
    if (!manifest || manifest.effect !== 'read' || manifest.flags.requires_operator_review || manifest.flags.physical_hardware) failure('primetech_hosted_procedure_unavailable');
    const operation = operationOf(manifest);
    const invoke = Object.hasOwn(operations, operation) && operations[operation];
    if (typeof invoke !== 'function') failure('primetech_hosted_procedure_unavailable');
    if (validateValue(input.input, manifest.input_schema).length) failure('primetech_procedure_input_schema_invalid');
    const started = now();
    const runId = 'ptr_' + crypto.randomUUID().replaceAll('-', '');
    const prefix = 'primetech/hosted/v1/' + accountId + '/' + runId;
    const execution = { operation, runtime_kind:manifest.runtime.kind, execution_id:runId, source_receipt_id:null,
      script_sha256:null, status:'completed', exit_code:null, duration_ms:0, script_bytes:null };
    const output = await invoke(input.input, Object.freeze({ accountId, runId }));
    if (!isObject(output) || output.ok === false || validateValue(output, manifest.output_schema).length) failure('primetech_procedure_output_verification_failed');
    execution.duration_ms = Math.max(0, now() - started);
    const verification = { kind:'output_schema', ok:true };
    const artifactText = JSON.stringify(output, null, 2) + '\n';
    const artifact = { ref:prefix + '/artifact.json', sha256:await digest(artifactText), bytes:bytes(artifactText).byteLength };
    const receiptRef = prefix + '/receipt.json';
    const receipt = { schema:'agentsam.primetech.procedure-receipt.v1', id:runId, status:'completed',
      started_at:new Date(started).toISOString(), completed_at:new Date(now()).toISOString(),
      duration_ms:Math.max(0,now()-started), procedure:{id:manifest.id,version:manifest.version,effect:manifest.effect},
      input_sha256:await digest(stableStringify(input)), manifest_sha256:await digest(stableStringify(manifest)), manifest_hash_basis:'canonical_json',
      entrypoint_sha256:null, output_sha256:await digest(stableStringify(output)), output_bytes:bytes(stableStringify(output)).byteLength,
      artifact_bytes:artifact.bytes, artifact_ref:artifact.ref, verification, execution, error:null };
    const metadata = { httpMetadata:{contentType:'application/json'}, customMetadata:{account_id:accountId,run_id:runId} };
    await bucket.put(artifact.ref, artifactText, metadata);
    await bucket.put(receiptRef, JSON.stringify(receipt), metadata);
    return { schema:'inneranimalmedia.primetech.procedure-run.v1', id:manifest.id,version:manifest.version,status:'completed',effect:manifest.effect,
      output,artifact,verification,execution,receipt:{id:runId,ref:receiptRef,written:true},duration_ms:Math.max(0,now()-started) };
  };
}
