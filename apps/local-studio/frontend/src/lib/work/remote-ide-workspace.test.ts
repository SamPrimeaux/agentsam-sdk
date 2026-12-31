import assert from 'node:assert/strict';
import test from 'node:test';
import { createRemoteIDEWorkspace, type RemoteIDESelection } from './remote-ide-workspace.ts';
import { createRemoteLocatorCodec } from './remote-workspace-locator.ts';

const github:RemoteIDESelection={source:'github',account:'example',repository:'example/sam',branch:'feature/editor',baseBranch:'main',canPush:true};
const drive:RemoteIDESelection={source:'drive',account:'drive@example.invalid'};
const r2:RemoteIDESelection={source:'r2',account:'a'.repeat(32),bucket:'sam-files',jurisdiction:'eu'};
const json=(body:unknown,status=200)=>Response.json(body,{status});
const file=(id:string,name:string,version='rev1',content='file body',readonly=false)=>({ok:true,file:{id,name,version,content,readonly}});

function request(url:string){return new URL(url,'https://agentsam.example');}

test('GitHub files and nested folders survive adapter reconstruction without populating a tree',async(t)=>{
  const calls:Array<{url:URL;method?:string;body?:unknown}>=[];
  let writing=false;
  t.mock.method(globalThis,'fetch',async(url:string,init?:RequestInit)=>{
    const u=request(url);
    calls.push({url:u,method:init?.method,body:typeof init?.body==='string'?JSON.parse(init.body):undefined});
    assert.equal(u.searchParams.get('account'),github.account);
    assert.equal(u.searchParams.get('repo'),github.repository);
    assert.equal(u.searchParams.get('branch'),github.branch);
    if(u.pathname.endsWith('/tree')){
      if(!u.searchParams.get('path'))return json({ok:true,entries:[
        {id:'README.md',name:'README.md',kind:'file',sha:'rev1'},
        {id:'src',name:'src',kind:'folder'},
      ]});
      assert.equal(u.searchParams.get('path'),'src');
      return json({ok:true,entries:[{id:'src/index.ts',name:'index.ts',kind:'file',sha:'rev1'}]});
    }
    assert.ok(u.pathname.endsWith('/file'));
    if(init?.method==='PUT'){
      assert.equal(u.searchParams.get('path'),'README.md');
      assert.deepEqual(JSON.parse(String(init.body)),{path:'README.md',branch:github.branch,content:'draft',expectedSha:'rev1'});
      return writing?json(file('README.md','README.md','rev2','draft')):json({ok:false,error:'version_conflict'},409);
    }
    const id=u.searchParams.get('path')!;
    return json(file(id,id.split('/').at(-1)!));
  });
  const first=createRemoteIDEWorkspace(github);
  const [root,folder]=await first.list();
  const second=createRemoteIDEWorkspace({...github});
  const [nested]=await second.list(folder.path);
  assert.equal(second.displayPath?.(nested.path),'src/index.ts');
  assert.equal(second.providerPath?.(nested.path),'src/index.ts');
  assert.equal(first.documentScope,second.documentScope);
  const third=createRemoteIDEWorkspace({...github});
  const before=calls.length;
  const reopened=await third.read(root.path);
  assert.equal(calls.length,before+1);
  assert.equal(reopened.path,root.path);
  assert.equal(reopened.displayName,'README.md');
  assert.equal(third.displayPath?.(root.path),'README.md');
  assert.equal(third.providerPath?.(root.path),'README.md');
  assert.equal((await createRemoteIDEWorkspace(github).read(nested.path)).displayName,'index.ts');
  const stale=await createRemoteIDEWorkspace(github).write(root.path,'draft','rev1');
  assert.equal(stale.ok,false);
  if(!stale.ok)assert.equal(stale.code,'version_conflict');
  writing=true;
  const saved=await createRemoteIDEWorkspace(github).write(root.path,'draft','rev1');
  assert.ok(saved.ok);
  assert.equal(saved.file.version,'rev2');
  assert.equal(saved.file.path,root.path);
  assert.equal(saved.file.displayName,'README.md');
});

test('a reconstructed file reference cannot be retargeted to another account, repository, branch or source',async(t)=>{
  const codec=createRemoteLocatorCodec(github);
  const ref=codec.child('',{id:'README.md',name:'README.md',kind:'file'});
  const rootFolder=codec.child('',{id:'src',name:'src',kind:'folder'});
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{calls++;throw Error('unexpected fetch');});
  for(const selection of [{...github,account:'other'},{...github,repository:'example/other'},{...github,branch:'main'},drive,r2]){
    const workspace=createRemoteIDEWorkspace(selection);
    await assert.rejects(workspace.read(ref.path),/no longer valid/);
    await assert.rejects(workspace.list(rootFolder.path),/no longer valid/);
    await assert.rejects(workspace.preview!(ref.path),/no longer valid/);
    assert.equal((await workspace.write(ref.path,'draft','rev1')).ok,false);
  }
  const workspace=createRemoteIDEWorkspace(github);
  await assert.rejects(workspace.read(rootFolder.path),/no longer valid/);
  await assert.rejects(workspace.read(ref.path.replace('README.md','..')),/no longer valid/);
  assert.equal((await workspace.write(ref.path,'draft',null)).ok,false);
  assert.equal(calls,0);
});

test('GitHub changes/diff project the same exact locator identity as the file tree',async(t)=>{
  const changes={path:'src/index.ts',status:'modified',additions:2,deletions:1,sha:'a'};
  t.mock.method(globalThis,'fetch',async(url:string)=>{
    const u=request(url);
    assert.ok(u.pathname.endsWith('/changes'));
    assert.equal(u.searchParams.get('base'),'main');
    const path=u.searchParams.get('path');
    if(path){
      assert.equal(path,'src/index.ts');
      return json({ok:true,base:'main',branch:github.branch,file:{...changes,patch:'@@',binary:false,originalText:'before',modifiedText:'after'}});
    }
    return json({ok:true,base:'main',branch:github.branch,files:[changes]});
  });
  const workspace=createRemoteIDEWorkspace(github);
  const status=await workspace.gitStatus!();
  assert.equal(status.files.length,1);
  const path=status.files[0].path;
  assert.equal(path,createRemoteLocatorCodec(github).providerFilePath('src/index.ts'));
  assert.equal(workspace.displayPath?.(path),'src/index.ts');
  assert.equal((await workspace.gitDiff!(path)).path,path);
});

test('Drive same-name siblings remain distinct by provider ID and renames do not change identity',async(t)=>{
  let renamed=false;
  t.mock.method(globalThis,'fetch',async(url:string,init?:RequestInit)=>{
    const u=request(url);
    assert.equal(u.searchParams.get('account'),drive.account);
    if(u.pathname.endsWith('/files')){
      if(u.searchParams.get('folder')==='root')return json({ok:true,entries:[{id:'dir_a',name:'Folder',kind:'folder'}]});
      assert.equal(u.searchParams.get('folder'),'dir_a');
      return json({ok:true,entries:[
        {id:'file_a',name:renamed?'Renamed.md':'Same.md',kind:'file',readonly:false},
        {id:'file_b',name:'Same.md',kind:'file',readonly:true},
      ]});
    }
    const id=u.searchParams.get('id');
    assert.equal(id,'file_a');
    if(u.searchParams.get('metadata')==='1')return json({ok:true,file:{id,name:'Renamed.md',mimeType:'text/markdown',version:'2',readonly:false}});
    if(init?.method==='PUT'){
      assert.deepEqual(JSON.parse(String(init.body)),{id:'file_a',content:'draft',expectedVersion:'1'});
      return json({ok:false,error:'version_conflict'},409);
    }
    return json(file('file_a','Renamed.md','2'));
  });
  const [folder]=await createRemoteIDEWorkspace(drive).list();
  const first=createRemoteIDEWorkspace(drive);
  const siblings=await first.list(folder.path);
  assert.notEqual(siblings[0].path,siblings[1].path);
  assert.equal(siblings[0].displayName,siblings[1].displayName);
  const second=createRemoteIDEWorkspace(drive);
  renamed=true;
  const renamedSiblings=await second.list(folder.path);
  assert.equal(siblings[0].path,renamedSiblings[0].path);
  assert.equal(renamedSiblings[0].displayName,'Renamed.md');
  const third=createRemoteIDEWorkspace(drive);
  assert.equal((await third.read(siblings[0].path)).displayName,'Renamed.md');
  assert.ok(third.displayPath?.(siblings[0].path)?.endsWith('/Renamed.md'));
  const save=await createRemoteIDEWorkspace(drive).write(siblings[0].path,'draft','1');
  assert.equal(save.ok,false);
  if(!save.ok)assert.equal(save.code,'version_conflict');
});

test('Drive native document and R2 object previews rehydrate without the listing cache',async(t)=>{
  const document=createRemoteLocatorCodec(drive).child('',{id:'doc_id',name:'Proposal',kind:'file'});
  t.mock.method(globalThis,'fetch',async(url:string)=>{
    const u=request(url);
    assert.equal(u.searchParams.get('metadata'),'1');
    assert.equal(u.searchParams.get('id'),'doc_id');
    return json({ok:true,file:{id:'doc_id',name:'Proposal',mimeType:'application/vnd.google-apps.document',readonly:true,version:'9'}});
  });
  const preview=await createRemoteIDEWorkspace(drive).preview!(document.path);
  assert.ok(preview);
  assert.equal(preview.displayName,'Proposal');
  assert.equal(preview.kind,'pdf');
  assert.equal(request(preview.url).searchParams.get('id'),'doc_id');
  t.mock.restoreAll();
  t.mock.method(globalThis,'fetch',async(url:string)=>{
    const u=request(url);
    assert.equal(u.searchParams.get('bucket'),'sam-files');
    assert.equal(u.searchParams.get('jurisdiction'),'eu');
    if(!u.searchParams.get('prefix'))return json({ok:true,entries:[
      {id:'a',name:'a',kind:'file'}, {id:'a/',name:'a',kind:'folder'},
    ]});
    assert.equal(u.searchParams.get('prefix'),'a/');
    return json({ok:true,entries:[{id:'a/photo.png',name:'photo.png',kind:'file'}]});
  });
  const [obj,folder]=await createRemoteIDEWorkspace(r2).list();
  assert.notEqual(obj.path,folder.path);
  const [image]=await createRemoteIDEWorkspace(r2).list(folder.path);
  const fresh=createRemoteIDEWorkspace(r2);
  const media=await fresh.preview!(image.path);
  assert.ok(media);
  assert.equal(media.kind,'image');
  assert.equal(media.displayName,'photo.png');
  assert.equal(request(media.url).searchParams.get('key'),'a/photo.png');
  assert.equal(fresh.displayPath?.(image.path),'a/photo.png');
  await assert.rejects(createRemoteIDEWorkspace({...r2,bucket:'other'}).preview!(image.path),/no longer valid/);
});
