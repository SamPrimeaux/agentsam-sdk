import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { materializeLocalCodeAttachments,safeAttachmentFilename } from '../frontend/src/lib/work/local-code-attachments.ts';

const bytes=Buffer.from([71,73,70,56,57,97,0,255,0]);
const makeRef=(id, name='Geaux.gif')=>({id,name,kind:'file',mimeType:'image/gif',size:bytes.length,source:{type:'blob',blobId:id},lifetime:'conversation'});
function fixture({badHash=false}={}){
  const calls=[];
  return {calls,read:async()=>new Blob([bytes]),request:async(route,method,body)=>{
    calls.push({route,method,body});
    if(route==='create'){
      const original=Buffer.from(body.content,'base64');
      assert.deepEqual(original,bytes);
      assert.equal(body.mode,0o600);
      return {path:'/home/user/'+body.path.slice(2),bytes:original.length,sha256:badHash?'bad':createHash('sha256').update(original).digest('hex')};
    }
    return {};
  }};
}
test('original animated file bytes are staged once per identity, verified, and safely cleaned',async()=>{
  const deps=fixture();
  const a=makeRef('a','../../Geaux.gif');
  const staged=await materializeLocalCodeAttachments([a,a,makeRef('b')],'acct_a','test',new AbortController().signal,deps);
  assert.equal(staged.files.size,2);
  assert.ok(staged.files.get('a').path.endsWith('Geaux.gif'));
  assert.ok(!staged.files.get('a').path.includes('/../'));
  assert.equal(deps.calls.filter(c=>c.route==='create').length,2);
  await staged.cleanup();
  const removed=deps.calls.filter(c=>c.route==='remove');
  assert.equal(removed.length,3);
  assert.ok(removed.slice(0,2).every(c=>c.body.expected_sha256&&!c.body.recursive));
  assert.equal(removed[2].body.recursive,undefined);
  assert.equal(safeAttachmentFilename('..'),'attachment');
});
test('rejects oversized and cross-account attachments before creating runtime files',async()=>{
  const deps=fixture();
  const signal=new AbortController().signal;
  await assert.rejects(materializeLocalCodeAttachments([{...makeRef('a'),size:40*1024*1024}],'acct_a','test',signal,deps),/limit/);
  await assert.rejects(materializeLocalCodeAttachments([{...makeRef('a'),source:{type:'remote',attachmentId:'x',accountId:'acct_b'}}],'acct_a','test',signal,deps),/different account/);
  assert.equal(deps.calls.length,0);
});
test('refuses a corrupt transfer receipt before making an attachment path available',async()=>{
  const deps=fixture({badHash:true});
  await assert.rejects(materializeLocalCodeAttachments([makeRef('a')],'acct_a','test',new AbortController().signal,deps),/integrity verification failed/);
});
