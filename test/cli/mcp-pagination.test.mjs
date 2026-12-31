import test from 'node:test';
import assert from 'node:assert/strict';
import {collectMcpToolPages} from '../../packages/runtime-protocol/src/mcp-pagination.js';
test('opaque empty cursor is a valid continuation and not an end-of-list marker',async()=>{
  const seen=[];
  const list=await collectMcpToolPages(async cursor=>{
    seen.push(cursor);
    return cursor===undefined?{tools:[{name:'a'}],nextCursor:''}:{tools:[{name:'b'}]};
  });
  assert.deepEqual(seen,[undefined,'']);
  assert.deepEqual(list.map(t=>t.name),['a','b']);
});
test('cycle, duplicate and deadline errors are not partial inventories',async()=>{
  let i=0;
  await assert.rejects(collectMcpToolPages(async()=>({tools:[{name:String(++i)}],nextCursor:'same'})),/mcp_cursor_invalid/);
  await assert.rejects(collectMcpToolPages(async()=>({tools:[{name:'repeat'}],nextCursor:'next'})),/mcp_tools_invalid/);
  await assert.rejects(collectMcpToolPages(async()=>({tools:[]}),{deadline:Date.now()-1}),/mcp_discovery_timeout/);
});
