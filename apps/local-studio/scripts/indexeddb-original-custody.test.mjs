import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

// Source-only test: translate the adapter's one runtime TS module import,
// without installing the app workspace or changing production resolution.
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../core/collection.js' && context.parentURL?.endsWith('/agentsam-content/src/storage/indexeddb.ts')) {
      return next('../core/collection.ts', context);
    }
    return next(specifier, context);
  },
});
const {createIndexedDbContentStorage} = await import('../../../packages/agentsam-content/src/storage/indexeddb.ts');
hook.deregister();

test('device original selection and single-object reopening never bulk hydrate the library',async()=>{
  const tables=new Map();
  const calls=[];
  const fakeDb={
    objectStoreNames:{contains:name=>tables.has(name)},
    createObjectStore(name,{keyPath}){tables.set(name,{keyPath,rows:new Map()});},
    transaction(name){
      const {keyPath,rows}=tables.get(name);
      const tx={};
      const request=(operation,key,run)=>{
        calls.push({name,operation,key});
        const result={result:run()};
        queueMicrotask(()=>tx.oncomplete?.());
        return result;
      };
      tx.objectStore=()=>({
        put(value){return request('put',value[keyPath],()=>{rows.set(value[keyPath],structuredClone(value));return value[keyPath];});},
        get(key){return request('get',key,()=>structuredClone(rows.get(key)));},
        getKey(key){return request('getKey',key,()=>rows.has(key)?key:undefined);},
        getAll(){return request('getAll',null,()=>[...rows.values()].map(row=>structuredClone(row)));},
        delete(key){return request('delete',key,()=>{rows.delete(key);});},
      });
      return tx;
    },
  };
  globalThis.indexedDB={
    open(){
      const req={result:fakeDb};
      queueMicrotask(()=>{req.onupgradeneeded?.();req.onsuccess?.();});
      return req;
    },
  };
  const a=createIndexedDbContentStorage('acct_a');
  const b=createIndexedDbContentStorage('acct_b');
  const original=new Uint8Array([0,255,1,128]);
  const uploaded=await a.stageOriginal({name:'original.gif',mime:'image/gif',bytes:original});
  assert.equal(a.provider.deliveryUrl(uploaded.ref),null);
  await b.provider.upload({name:'other.bin',mime:'application/octet-stream',bytes:new Uint8Array(1024)});
  assert.ok(!calls.some(op=>op.operation==='getAll'));
  const restarted=createIndexedDbContentStorage('acct_a');
  const reopened=await restarted.readBlob(uploaded.ref);
  assert.equal(reopened.type,'image/gif');
  assert.deepEqual(new Uint8Array(await reopened.arrayBuffer()),original);
  assert.equal(await b.readBlob(uploaded.ref),null);
  assert.equal(await restarted.hasOriginal(uploaded.ref),true);
  assert.equal(await b.hasOriginal(uploaded.ref),false);
  assert.equal((await restarted.provider.head(uploaded.ref)).bytes,original.length);
  assert.ok(!calls.some(op=>op.operation==='getAll'));
  await b.provider.delete(uploaded.ref);
  assert.ok(await restarted.readBlob(uploaded.ref));
  await restarted.provider.delete(uploaded.ref);
  assert.equal(await restarted.readBlob(uploaded.ref),null);
  assert.ok(!calls.some(op=>op.operation==='getAll'));
  // Listing assets must warm only the displayed page's linked originals.
  const first=await a.provider.upload({name:'first.gif',mime:'image/gif',bytes:original});
  const second=await a.provider.upload({name:'second.gif',mime:'image/gif',bytes:original});
  const draft=await a.stageOriginal({name:'draft.gif',mime:'image/gif',bytes:original});
  const asset=(id,ref,createdAt)=>({id,accountId:'acct_a',providerRefs:[{provider:'local',ref}],createdAt,tags:[]});
  await a.store.put(asset('first',first.ref,'2027-01-01T10:00:00Z'));
  await a.store.put(asset('second',second.ref,'2027-01-01T12:00:00Z'));
  const fresh=createIndexedDbContentStorage('acct_a');
  const offset=calls.length;
  const page=await fresh.store.list({limit:1});
  assert.equal(page.total,2);
  assert.equal(page.assets[0].id,'second');
  assert.ok(fresh.provider.deliveryUrl(second.ref));
  assert.equal(fresh.provider.deliveryUrl(first.ref),null);
  assert.equal(fresh.provider.deliveryUrl(draft.ref),null);
  assert.deepEqual(calls.slice(offset).filter(op=>op.name==='objects'),[{name:'objects',operation:'get',key:'acct_a:'+second.ref}]);
  delete globalThis.indexedDB;
});
