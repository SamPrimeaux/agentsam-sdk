// Cross-app integration: Design Canvas source projects persist through the
// Local Studio Canvas API. Lives at repo root so neither app imports the other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { build } from 'esbuild';
import { handleCanvasRequest } from '../../apps/local-studio/backend/worker/work-canvas.js';
import { canvasStorageFixture } from '../../apps/local-studio/backend/worker/test/canvas-storage-fixture.mjs';

const bundled = await build({
  stdin: { contents: "export * from './source-project'; export * from './creative-model'; export * from './creative-artifact-store';", resolveDir: new URL('../../apps/design-canvas/src/', import.meta.url).pathname },
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const model = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const sha = value => createHash('sha256').update(value).digest('hex');
const arrayBuffer = value => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);

// Minimal ordinary ZIP writer for deterministic regression fixtures.
function zip(files) {
  let offset=0;
  const locals=[], central=[];
  for(const [name,text] of Object.entries(files)) {
    const n=Buffer.from(name), raw=Buffer.from(text), packed=deflateRawSync(raw);
    const local=Buffer.alloc(30), directory=Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);
    local.writeUInt32LE(packed.length,18);local.writeUInt32LE(raw.length,22);local.writeUInt16LE(n.length,26);
    directory.writeUInt32LE(0x02014b50);directory.writeUInt16LE(20,4);directory.writeUInt16LE(20,6);directory.writeUInt16LE(8,10);
    directory.writeUInt32LE(packed.length,20);directory.writeUInt32LE(raw.length,24);directory.writeUInt16LE(n.length,28);directory.writeUInt32LE(offset,42);
    locals.push(local,n,packed);central.push(directory,n);offset+=local.length+n.length+packed.length;
  }
  const directory=Buffer.concat(central), end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(files).length,8);end.writeUInt16LE(Object.keys(files).length,10);
  end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,directory,end]);
}
const html='<html><head><script src="./runtime.js"></script></head><body><button>Open</button></body></html>';
const id='source-test:screen.html';
const catalog={schema:'agentsam.design-canvas.collection.v1',id:'source-test',boards:[{id,filename:'screen.html',family:'source-test',title:'Screen',category:'Flow',page:'flow',width:375,height:812,x:0,y:0,interactive:true,source_sha256:sha(html)}]};
const files={'collection.json':JSON.stringify(catalog),'screen.html':html,'runtime.js':'window.runtimeReady = true;'};
const archive=zip(files);
const unpack=()=>model.unpackSourceCollection(arrayBuffer(archive),sha(archive),'tpl_source_test');

test('source edits and comments survive create, reopen and conflict-aware updates through the shared Canvas API',async t=>{
  const fixture=canvasStorageFixture();t.after(fixture.close);
  const fetcher=(url,init)=>handleCanvasRequest(new Request('https://studio.example'+url,init),fixture.env,'owner_a',{accountId:'account_a',accountRole:'owner'});
  const project=await unpack();
  const artifact=model.makeArtifact('code','Source project',project);
  const first=await model.persistCreativeArtifact(artifact,undefined,fetcher);
  assert.equal(first.revision,1);
  const reopened=await model.loadCreativeArtifacts(fetcher);
  assert.deepEqual(reopened.artifacts[0].data,project);
  const updated={...artifact,updatedAt:new Date().toISOString(),data:model.updateSourceProject(project,{[id]:{content:html.replace('Open','Edited'),width:390,height:844}},{[id]:'Saved comment'},id)};
  const second=await model.persistCreativeArtifact(updated,first,fetcher);
  assert.equal(second.revision,2);
  assert.notEqual(second.contentHash,first.contentHash);
  const again=await model.loadCreativeArtifacts(fetcher);
  assert.deepEqual(again.artifacts[0].data,updated.data);
  await assert.rejects(model.persistCreativeArtifact(artifact,first,fetcher));
  const other=(url,init)=>handleCanvasRequest(new Request('https://studio.example'+url,init),fixture.env,'owner_b',{accountId:'account_b',accountRole:'owner'});
  assert.equal((await model.loadCreativeArtifacts(other)).artifacts.length,0);
});
