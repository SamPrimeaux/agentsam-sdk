import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectOwnedPrimeTechArtifact } from './primetech-hosted-media.js';
const bytes=new TextEncoder().encode('real asset');
function env(){return { DB:{prepare(sql){return {bind(id,owner){return {first:async()=>id==='asset_one'&&owner==='acct_one'?{mime_type:'text/plain',file_size_bytes:bytes.length,r2_bucket:'artifacts',r2_key:'owned/key',name:'asset.txt'}:null}}}}}, ARTIFACTS:{get:async key=>{assert.equal(key,'owned/key');return {body:new Blob([bytes]).stream(),httpMetadata:{contentType:'text/plain'}}}}};}
test('hosted media preflight reads the original owned library artifact and hashes actual bytes',async()=>{
  const result=await inspectOwnedPrimeTechArtifact(env(),'acct_one','asset_one');
  assert.equal(result.byteLength,bytes.length);assert.equal(result.contentType,'text/plain');
  assert.match(result.sha256,/^[a-f0-9]{64}$/);
});
test('hosted media preflight cannot read another account or caller-supplied R2 keys',async()=>{
  await assert.rejects(inspectOwnedPrimeTechArtifact(env(),'acct_other','asset_one'),/asset_not_found/);
  await assert.rejects(inspectOwnedPrimeTechArtifact(env(),'acct_one','../owned/key'),/asset_not_found/);
});
