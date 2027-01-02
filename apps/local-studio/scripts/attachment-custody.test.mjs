import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {stageDeviceOriginal,promoteDeviceOriginal,checkDeviceOriginalCapacity} from '../frontend/src/lib/content/chat-attachment-custody.ts';

const original = new Uint8Array([71,73,70,56,57,97,0,255,128,1]);
const file = new File([original],'original.gif',{type:'image/gif'});
const hash = createHash('sha256').update(original).digest('hex');
const account = 'acct_a';
async function stage() {
  return stageDeviceOriginal(file,account,'file',file.type,async input=>{
    assert.deepEqual(input.bytes,original);
    assert.equal(input.mime,file.type);
    return {ref:'loc_original'};
  });
}
const read = async()=>file;
const persist = async(blob,owner) => ({
  id:'ast_durable',accountId:owner,name:blob.name,size:blob.size,mimeType:blob.type,sha256:hash
});

test('selection stages the exact original on-device without a network operation',async()=>{
  const before=globalThis.fetch;
  globalThis.fetch=async()=>{throw new Error('unexpected network request')};
  try {
    const ref=await stage();
    assert.deepEqual(ref.source,{type:'blob',blobId:'loc_original',accountId:account});
    assert.equal(ref.sha256,hash);
    assert.equal(ref.size,original.length);
  } finally {globalThis.fetch=before;}
});

test('local storage failure is explicit; no durable fallback',async()=>{
  const before=globalThis.fetch;
  globalThis.fetch=async()=>{throw new Error('unexpected network request')};
  try {
    await assert.rejects(stageDeviceOriginal(file,account,'file',file.type,async()=>{throw new Error('quota exceeded')}),/quota exceeded/);
    await assert.rejects(stageDeviceOriginal(file,'','file',file.type,async()=>{throw new Error('unexpected local write')}),/Select an account/);
  } finally {globalThis.fetch=before;}
});

test('explicit durable promotion preserves logical identity and verifies original bytes',async()=>{
  const ref=await stage();
  let uploads=0;
  const promoted=await promoteDeviceOriginal(ref,account,read,async(blob,owner)=>{
    uploads++;
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()),original);
    assert.equal(blob.name,file.name);
    return persist(blob,owner);
  });
  assert.equal(promoted.id,ref.id);
  assert.equal(promoted.sha256,hash);
  assert.deepEqual(promoted.source,{type:'remote',attachmentId:'ast_durable',accountId:account});
  assert.equal(await promoteDeviceOriginal(promoted,account,read,async()=>{throw new Error('duplicate upload')}),promoted);
  assert.equal(uploads,1);
  assert.equal(ref.source.type,'blob');
});

test('promotion rejects cross-account, changed local originals, bad receipts and cancellation',async()=>{
  const ref=await stage();
  const refuse=async()=>{throw new Error('unexpected upload')};
  await assert.rejects(promoteDeviceOriginal(ref,'acct_other',read,refuse),/different account/);
  await assert.rejects(promoteDeviceOriginal(ref,account,async()=>new Blob([new Uint8Array(original.length)]),refuse),/integrity/);
  await assert.rejects(promoteDeviceOriginal(ref,account,read,async()=>({...await persist(file,account),accountId:'acct_other'})),/verified account-owned original/);
  await assert.rejects(promoteDeviceOriginal(ref,account,read,async()=>{throw new Error('network unavailable')}),/network unavailable/);
  const controller=new AbortController();
  controller.abort();
  await assert.rejects(promoteDeviceOriginal(ref,account,read,refuse,controller.signal),{name:'AbortError'});
  assert.equal(ref.source.type,'blob');
});

test('device capacity estimate rejects oversized selection before reading bytes',async()=>{
  const descriptor=Object.getOwnPropertyDescriptor(globalThis.navigator,'storage');
  Object.defineProperty(globalThis.navigator,'storage',{configurable:true,value:{estimate:async()=>({quota:100,usage:95})}});
  const selected=new File([original],'original.gif',{type:'image/gif'});
  selected.arrayBuffer=async()=>{throw new Error('read should not begin');};
  try {
    await assert.rejects(stageDeviceOriginal(selected,account,'image',selected.type,async()=>{throw new Error('write should not begin');}),/Not enough estimated device storage/);
  } finally {
    if(descriptor) Object.defineProperty(globalThis.navigator,'storage',descriptor);
    else delete globalThis.navigator.storage;
  }
});

test('quota estimate is advisory and unavailable estimation does not select another destination',async()=>{
  await checkDeviceOriginalCapacity(5,async()=>({quota:100,usage:95}));
  await checkDeviceOriginalCapacity(100,async()=>({}));
  await checkDeviceOriginalCapacity(100,async()=>{throw new Error('unavailable');});
  await assert.rejects(checkDeviceOriginalCapacity(6,async()=>({quota:100,usage:95})),/no storage destination was changed/);
});
