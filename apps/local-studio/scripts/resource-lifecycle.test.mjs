import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { planConversationResources, virtualizedResourceManifest } from '../frontend/src/lib/content/resource-context.ts';
import { createResourceLeaseCache } from '../frontend/src/lib/content/resource-session-cache.ts';
import { persistedDraftReferences } from '../frontend/src/lib/content/resource-draft-refs.ts';
import { readNativeOriginal, pickNativeOriginalEntries, probeNativeOriginal } from '../frontend/src/lib/content/native-original-client.ts';
const acct='acct_owner';
const ref=(id,name=id+'.pdf',size=12)=>({id,name,size,kind:'file',mimeType:'application/pdf',lifetime:'conversation',sha256:'a'.repeat(64),source:{type:'blob',blobId:'loc_'+id,accountId:acct}});
test('new turns virtualize unrelated history and expose no physical handles',()=>{
  const old=ref('old_123456','old.pdf');
  const current=ref('new_123456','new.pdf');
  const history=Array.from({length:30},()=>({role:'user',content:'previous',attachments:[old]}));
  const plan=planConversationResources([...history,{role:'user',content:'new task',attachments:[current]}]);
  assert.equal(plan.flatMap(row=>row.selected).length,1);
  assert.deepEqual(plan.at(-1).selected,[current]);
  const manifest=virtualizedResourceManifest([old]);
  assert.match(manifest,/old.pdf/);
  assert.ok(!manifest.includes(old.source.blobId));
});
test('explicit named earlier versions are bounded, current originals are never demoted',()=>{
  const old=ref('old_123456','drawing.pdf');
  const promoted={...old,source:{type:'remote',attachmentId:'ast_1',accountId:acct}};
  const unrelated=ref('unrelated_123456','wing.pdf');
  const plan=planConversationResources([
    {role:'user',content:'earlier',attachments:[old]},
    {role:'user',content:'promoted',attachments:[promoted,unrelated]},
    {role:'user',content:'compare drawing.pdf, not swing.pdf'},
  ]);
  assert.deepEqual(plan.flatMap(row=>row.selected),[promoted]);
  assert.deepEqual(plan[0].deferred,[old]);
  assert.ok(plan[1].deferred.includes(unrelated));
  const many=Array.from({length:5},(_,i)=>ref('ref_'+i,'file'+i+'.pdf'));
  assert.equal(planConversationResources([{role:'user',content:'old',attachments:many},{role:'user',content:many.map(r=>r.name).join(' ')}]).flatMap(r=>r.selected).length,3);
});
test('derived session leases coalesce, protect active data, reconcile released entries',async()=>{
  let time=0,loads=0;
  const cache=createResourceLeaseCache({maxBytes:4,maxEntries:1,ttlMs:10,size:s=>s.length,now:()=>time});
  const [a,b]=await Promise.all([cache.acquire('acct:a',async()=>{loads++;return 'abc';}),cache.acquire('acct:a',async()=>{loads++;return 'wrong';})]);
  assert.equal(loads,1);
  assert.equal(b.value,'abc');
  const c=await cache.acquire('acct:b',async()=> 'def');
  time=20;cache.reconcile();
  assert.equal(cache.stats().leases,3);
  assert.equal(cache.stats().entries,2);
  a.release();b.release();c.release();cache.reconcile();
  assert.equal(cache.stats().leases,0);
  assert.equal(cache.stats().entries,1);
  time=31;cache.reconcile();assert.equal(cache.stats().entries,0);
  await assert.rejects(cache.acquire('failed',async()=>{throw Error('failure');}));
  assert.equal(cache.stats().entries,0);
});
test('draft restart persists scoped immutable refs and strips previews or unscoped entries',()=>{
  const original=ref('a');
  const {target}=persistedDraftReferences({target:[{...original,previewUrl:'blob:ephemeral'}, {...original,id:'b',source:{type:'blob',blobId:'loc_b'}}]});
  assert.deepEqual(target,[original]);
  assert.equal('previewUrl' in target[0],false);
});
test('native picker and reopened ranges stay account scoped and bounded',async()=>{
  const bytes=new Uint8Array(1024*1024+7).fill(123);
  const sha256=createHash('sha256').update(bytes).digest('hex');
  const entry={ref:'localoriginal_'+'a'.repeat(32),accountId:acct,name:'drawing.dat',bytes:bytes.length,sha256};
  const native={...ref('native','drawing.dat',bytes.length),sha256,source:{type:'blob',blobId:entry.ref,accountId:acct,storage:'native'}};
  const requests=[];
  const bridge=async request=>{
    requests.push(request);
    if(request.op==='status')return {persistentOriginalRefs:true};
    if(request.op==='pick_originals')return {entries:[entry]};
    const page=bytes.subarray(request.offset,request.offset+request.limit);
    return {ref:entry.ref,accountId:acct,sha256,totalBytes:bytes.length,offset:request.offset,bytes:page.length,data:Buffer.from(page).toString('base64')};
  };
  assert.deepEqual(await pickNativeOriginalEntries(acct,3,bridge),[entry]);
  await probeNativeOriginal(native,acct,bridge);
  const blob=await readNativeOriginal(native,acct,undefined,bridge);
  assert.equal(createHash('sha256').update(new Uint8Array(await blob.arrayBuffer())).digest('hex'),sha256);
  assert.ok(requests.filter(r=>r.op==='read_original_range').every(r=>r.limit<=512*1024));
  await assert.rejects(readNativeOriginal(native,'other',undefined,bridge),/account/);
  await assert.rejects(readNativeOriginal(native,acct,undefined,async r=>({...await bridge(r),offset:1})),/receipt/);
});

test('signed Local Code scratch leases reconcile only terminal-released exact copies',async()=>{
  const {createLocalCodeLease,reconcileLocalCodeLeases}=await import('../frontend/src/lib/work/local-code-lease.ts');
  const token='test-native-machine-authority', root='~/.agentsam/attachment-runs';
  const file='1-selected.bin', checksum=createHash('sha256').update('selected').digest('hex');
  const files=new Map(), dirs=new Set([root]);
  const hash=value=>createHash('sha256').update(value).digest('hex');
  let failRemove=false;
  const missing=()=>Object.assign(Error('not found'),{status:404});
  const io={
    async write(route,method,body){
      const path=body.path;
      if(route==='create'||route==='write'){
        if(route==='write')assert.equal(body.expected_sha256,hash(files.get(path)));
        files.set(path,body.content);return {sha256:hash(body.content)};
      }
      assert.equal(route,'remove');
      assert.equal(body.recursive,undefined);
      if(dirs.has(path)){dirs.delete(path);return {};}
      if(!files.has(path))throw missing();
      if(failRemove&&path.endsWith(file))throw Error('interrupted cleanup');
      assert.equal(body.expected_sha256,hash(files.get(path)));
      files.delete(path);return {};
    },
    async get(route,query){
      const path=query.path;
      if(route==='stat'){if(!dirs.has(path))throw missing();return {entry:{kind:'directory'}};}
      if(route==='list'){
        const entries=[...dirs].filter(name=>name.startsWith(path+'/')&&!name.slice(path.length+1).includes('/')).map(name=>({name:name.slice(path.length+1),kind:'directory'}));
        entries.push(...[...files.keys()].filter(name=>name.startsWith(path+'/')&&!name.slice(path.length+1).includes('/')).map(name=>({name:name.slice(path.length+1),kind:'file'})));
        return {entries};
      }
      assert.equal(route,'read');if(!files.has(path))throw missing();
      return {content:files.get(path),sha256:hash(files.get(path))};
    },
  };
  const activeId='11111111-1111-4111-8111-111111111111', releasedId='22222222-2222-4222-8222-222222222222';
  for(const id of [activeId,releasedId])dirs.add(root+'/'+id);
  const active=await createLocalCodeLease(acct,token,activeId,io);
  const released=await createLocalCodeLease(acct,token,releasedId,io);
  await active.register(file,checksum);await released.register(file,checksum);
  for(const id of [activeId,releasedId])files.set(root+'/'+id+'/'+file,'selected');
  failRemove=true;await released.release();failRemove=false;
  // Credential/account mismatches cannot authorize reclamation.
  await reconcileLocalCodeLeases('other',token,io);
  await reconcileLocalCodeLeases(acct,'different-token',io);
  assert.ok(files.has(root+'/'+releasedId+'/'+file));
  await reconcileLocalCodeLeases(acct,token,io);
  assert.ok(!files.has(root+'/'+releasedId+'/'+file));
  assert.ok(files.has(root+'/'+activeId+'/'+file));
  assert.ok(files.has(root+'/'+activeId+'/.agentsam-lease.json'));
});
