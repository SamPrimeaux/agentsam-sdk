import { serveAccountLibraryFile } from './work-library-resources.js';
const MAX_BYTES = 20 * 1024 * 1024;
function fail(code) { const error = new Error(code); error.code = code; throw error; }
/** Only registered account Library artifacts are eligible. The original
 * storage authority is resolved by the existing owned-artifact reader. */
export async function inspectOwnedPrimeTechArtifact(env, accountId, assetId) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(accountId || '') || !/^[A-Za-z0-9_-]{1,128}$/.test(assetId || '')) fail('primetech_asset_not_found');
  const row = await env.DB.prepare('SELECT mime_type,file_size_bytes FROM agentsam_artifacts WHERE id=? AND user_id=? LIMIT 1').bind(assetId, accountId).first();
  if (!row) fail('primetech_asset_not_found');
  if (Number(row.file_size_bytes) > MAX_BYTES) fail('primetech_asset_preflight_size_limit');
  const response = await serveAccountLibraryFile(env, accountId, assetId);
  if (!response.ok || !response.body) fail('primetech_asset_unavailable');
  const reader = response.body.getReader();
  let length = 0;
  const chunks = [];
  try {
    while (true) {
      const {value,done}=await reader.read();
      if(done)break;
      length+=value.byteLength;
      if(length>MAX_BYTES)fail('primetech_asset_preflight_size_limit');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
  if(!length)fail('primetech_asset_empty');
  const data = new Uint8Array(length);
  let offset=0;
  for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.byteLength;}
  const sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('');
  return {ok:true,assetId,contentType:String(row.mime_type||response.headers.get('content-type')||'application/octet-stream'),byteLength:length,sha256};
}
