import test from 'node:test';
import assert from 'node:assert/strict';
import { projectComposerCatalog, filterComposerCatalog, COMPOSER_GROUPS } from '../../../packages/agentsam-workbench/src/agent/capability-catalog.ts';
import { receiveSideStageRegistry, sideStageComposerWidgets } from '../frontend/agentsam/side-stage-actions.ts';

const connected = {provider:'cloudflare',kind:'oauth',display_name:'Cloudflare',status:'connected'};
const mcp = {id:'pmcp',plugin_key:'agentsam-mcp',display_name:'AgentSam MCP',plugin_kind:'mcp',
  composer_visible:true,is_enabled:true,setup_status:'connected',auth_type:'oauth',health_status:'healthy',tool_count:14};
test('Settings/OAuth status projects into composer without inventing tool permissions', () => {
  const catalog=projectComposerCatalog({connections:[connected],plugins:[mcp]});
  assert.equal(catalog.find(x=>x.mention==='@cloudflare')?.ready,true);
  assert.equal(catalog.find(x=>x.mention==='@agentsam-mcp')?.kind,'mcp');
  assert.equal(catalog.find(x=>x.mention==='@agentsam-mcp')?.action.type,'mention');
  assert.equal(catalog.some(x=>x.mention==='@gmail'),false);
  assert.ok(COMPOSER_GROUPS.some(group=>group.kind==='agent'));
});
test('Disconnected or unhealthy providers never appear as ready', () => {
  const catalog=projectComposerCatalog({
    connections:[{...connected,status:'not_configured'}],
    plugins:[{...mcp,health_status:'auth_error'}, {...mcp,id:'hidden',composer_visible:0}],
  });
  assert.equal(catalog.length,2);
  assert.ok(catalog.every(entry=>!entry.ready && entry.action.type==='setup'));
  assert.equal(catalog.find(entry=>entry.kind==='mcp')?.status,'reconnect');
});
test('Visible plugins use real boolean settings fields; no stale numeric-only filtering', () => {
  const valid={...mcp,plugin_key:'github',id:'github',plugin_kind:'plugin',
    mention_aliases:['@github'],tool_count:3};
  const catalog=projectComposerCatalog({plugins:[valid,{...valid,id:'disabled',is_enabled:false},
    {...valid,id:'invisible',composer_visible:false}]});
  assert.deepEqual(catalog.map(x=>x.mention),['@github']);
});
test('SideStage + and composer @ expose exactly the same mounted widget actions', () => {
  const registry=[
    {id:'browser',pluginId:'plg_aaaaaaaa',stageId:'browser',label:'Browser',description:'Browse',icon:'globe',renderer:'builtin',tabKind:'browser'},
    {id:'cli',pluginId:'plg_bbbbbbbb',stageId:'cli',label:'CLI',description:'Terminal',icon:'terminal',renderer:'builtin',tabKind:'terminal'},
  ];
  const SIDE_STAGE_ACTIONS=receiveSideStageRegistry(registry).map(x=>({tab:x.tabKind}));
  const widgets=sideStageComposerWidgets();
  const projected=projectComposerCatalog({widgets});
  assert.deepEqual(projected.map(x=>x.action.type),SIDE_STAGE_ACTIONS.map(()=> 'open-side-stage'));
  assert.deepEqual(new Set(projected.map(x=>x.action.type==='open-side-stage'?x.action.tab:'')),
    new Set(SIDE_STAGE_ACTIONS.map(x=>x.tab)));
  assert.equal(filterComposerCatalog(projected,'@cl')[0]?.mention,'@cli');
  assert.equal(filterComposerCatalog(projected,'browser')[0]?.action.type,'open-side-stage');
});

test('underscore plugin keys and unknown health stay visible with truthful status', () => {
  const catalog=projectComposerCatalog({plugins:[
    {id:'gd',plugin_key:'google_drive',display_name:'Google Drive',plugin_kind:'oauth',
     is_enabled:true,setup_status:'connected',auth_type:'oauth',health_status:'unknown',
     setup_url:'/api/plugins/gd/connect'},
    {id:'gh',plugin_key:'github',display_name:'GitHub',plugin_kind:'oauth',
     is_enabled:true,setup_status:'unconfigured',auth_type:'oauth',health_status:'auth_error',
     setup_url:'/api/plugins/gh/connect'},
  ]});
  const drive=catalog.find(x=>x.id==='plugin:gd');
  assert.equal(drive?.mention,'@google-drive');
  assert.equal(drive?.status,'unknown');
  assert.equal(drive?.setupUrl,'/api/plugins/gd/connect');
  const github=catalog.find(x=>x.id==='plugin:gh');
  assert.equal(github?.ready,false);
  assert.equal(github?.status,'reconnect');
  assert.equal(github?.action.type,'setup');
});

import { capabilityReference,addCapabilityReference,validCapabilityReferences,MAX_COMPOSER_CAPABILITIES } from '../frontend/src/lib/work/composer-capability-reference.ts';
import { searchConnectedAgentTools } from '../backend/worker/connected-agent-tools.js';

test('new custom installs and skills use durable IDs, even with identical aliases',()=>{
  const entries=projectComposerCatalog({plugins:[
    {...mcp,id:'first',plugin_key:'custom.one',mention_aliases:['@my-tool']},
    {...mcp,id:'second',plugin_key:'custom.two',mention_aliases:['@my-tool']},
    {...mcp,id:'stale',plugin_key:'custom.one',is_enabled:false},
  ],skills:[{id:'skill_new',label:'Customer skill',mention:'my-tool',ready:true}]});
  const matches=filterComposerCatalog(entries,'my-tool');
  assert.equal(matches.length,3);
  const refs=matches.map(capabilityReference);
  assert.equal(new Set(refs.map(x=>x.id)).size,3);
  assert.deepEqual(validCapabilityReferences(JSON.parse(JSON.stringify(refs))),refs);
  assert.deepEqual(addCapabilityReference(refs,refs[0]),refs);
  assert.deepEqual(validCapabilityReferences([{...refs[0],id:'skill:foreign'}]),[]);
  assert.equal(capabilityReference({...matches[0],ready:false}),null);
});
test('selection limits never replace an already-selected capability',()=>{
  const refs=Array.from({length:MAX_COMPOSER_CAPABILITIES},(_,i)=>({id:'plugin:'+i,kind:'plugin',label:'Plugin '+i,mention:'@custom'}));
  assert.deepEqual(addCapabilityReference(refs,{...refs[0],id:'plugin:overflow'}),refs);
});
test('discovery constrains exact plugin key and retains account policy even on colliding tool labels',async()=>{
  const runtime={tools:[{plugin_key:'custom.one',tool_key:'one.search',description:'search'},{plugin_key:'custom.two',tool_key:'two.search',description:'search'}]};
  assert.deepEqual((await searchConnectedAgentTools(runtime,'search',()=>true,'custom.two')).tools.map(x=>x.tool_key),['two.search']);
  assert.equal((await searchConnectedAgentTools(runtime,'search',()=>false,'custom.two')).total,0);
  assert.equal((await searchConnectedAgentTools(runtime,'search',()=>true,'custom.missing')).total,0);
});
