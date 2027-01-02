import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DeviceOriginalUnavailableError } from '../frontend/src/lib/content/chat-attachment-custody.ts';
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
      return {path:'/workspace/fixture/'+body.path.slice(2),bytes:original.length,sha256:badHash?'bad':createHash('sha256').update(original).digest('hex')};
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
  await assert.rejects(materializeLocalCodeAttachments([{...makeRef('a'),source:{type:'blob',blobId:'x',accountId:'acct_b'}}],'acct_a','test',signal,deps),/different account/);
  assert.equal(deps.calls.length,0);
});
test('refuses a corrupt transfer receipt before making an attachment path available',async()=>{
  const deps=fixture({badHash:true});
  await assert.rejects(materializeLocalCodeAttachments([makeRef('a')],'acct_a','test',new AbortController().signal,deps),/integrity verification failed/);
});

test('negotiated binary transfer stages an original above the legacy transport ceiling without base64',async()=>{
  const size=35*1024*1024;
  const blob=new Blob([Buffer.alloc(size,0xa5)]);
  const digest=createHash('sha256').update(Buffer.alloc(size,0xa5)).digest('hex');
  const calls=[];
  const deps={
    read:async()=>blob,
    request:async(route,method,body)=>{calls.push({route,method,body});return{};},
    binaryCreate:async(path,body,sha256)=>{
      assert.equal(body,blob);
      assert.equal(sha256,digest);
      return {path,bytes:size,sha256};
    },
  };
  const result=await materializeLocalCodeAttachments([{...makeRef('large'),size,sha256:digest}],'acct_a','test',new AbortController().signal,deps);
  assert.equal(result.files.get('large').size,size);
  assert.ok(!calls.some(call=>call.route==='create'));
  await result.cleanup();
  assert.equal(calls.filter(call=>call.route==='remove')[0].body.expected_sha256,digest);
});

test('binary failure does not fall back and cleans only the exact original candidate',async()=>{
  const deps=fixture();
  deps.binaryCreate=async()=>{throw new Error('receipt lost')};
  await assert.rejects(materializeLocalCodeAttachments([makeRef('a')],'acct_a','test',new AbortController().signal,deps),/receipt lost/);
  assert.ok(!deps.calls.some(call=>call.route==='create'));
  assert.equal(deps.calls.find(call=>call.route==='remove').body.expected_sha256,createHash('sha256').update(bytes).digest('hex'));
});

test('unavailable historical device originals do not block current native execution',async()=>{
  const deps=fixture();
  deps.read=async(ref)=>{if(ref.id==='old')throw new DeviceOriginalUnavailableError();return new Blob([bytes]);};
  const staged=await materializeLocalCodeAttachments([makeRef('old'),makeRef('current')],'acct_a','test',new AbortController().signal,deps,{optionalMissing:new Set(['old'])});
  assert.deepEqual([...staged.missing],['old']);
  assert.ok(staged.files.has('current'));
  assert.equal(deps.calls.filter(call=>call.route==='create').length,1);
  await staged.cleanup();
});

test('missing current originals and historical integrity errors fail explicitly',async()=>{
  const deps=fixture();
  deps.read=async()=>{throw new DeviceOriginalUnavailableError();};
  await assert.rejects(materializeLocalCodeAttachments([makeRef('current')],'acct_a','test',new AbortController().signal,deps,{optionalMissing:new Set()}),{name:'DeviceOriginalUnavailableError'});
  assert.ok(!deps.calls.some(call=>call.route==='create'));
  deps.read=async()=>{throw new Error('integrity verification failed');};
  await assert.rejects(materializeLocalCodeAttachments([makeRef('old')],'acct_a','test',new AbortController().signal,deps,{optionalMissing:new Set(['old'])}),/integrity verification failed/);
});
