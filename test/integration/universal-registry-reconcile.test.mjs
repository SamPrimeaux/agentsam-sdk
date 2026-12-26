import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectUniversalRegistry, summarizeLiveRegistry, REGISTRY_INVENTORY_QUERIES, summarizeRegistryInventory } from '../../src/registry/universal-reconcile.js';
const catalog={
  schema:'agentsam.universal-source-registry.v1',
  commands:[{id:'cli_1',package_name:'@inneranimalmedia/agentsam-sdk',package_version:'2.6.18',source_sha256:'sha'}],
  tools:[{id:'repository.inspect'}],
  skills:[{id:'sdk',source:'skills/sdk/SKILL.md',npm_package_name:'@inneranimalmedia/agentsam-sdk',
    npm_source_version:'2.6.18',content_checksum:'checksum'}],
  scripts:[{source:'scripts/example.mjs'}],hooks:[],rules:[],
};
function fixture(resolve){
  const calls=[];
  const db={
    prepare(sql){
      return{
        bind(...values){
          calls.push({sql,values});
          return{async all(){return{results:resolve(sql,values)||[]};}};
        },
      };
    },
  };
  return{db,calls};
}
test('platform discovery cannot read any unscoped private execution history',async()=>{
  const {db,calls}=fixture(sql=>{
    if(sql.includes('FROM agentsam_tools'))return[{tool_key:'repository.inspect'}];
    if(sql.includes('FROM agentsam_workflows'))return[
      {id:'wf_test',workflow_key:'code.index.build',revision:1,scope_type:'platform',lifecycle:'active',entry_node_key:'start'},
    ];
    if(sql.includes('FROM agentsam_workflow_nodes'))return[
      {workflow_id:'wf_test',node_key:'start',node_kind:'action'},
      {workflow_id:'wf_test',node_key:'out',node_kind:'output'},
    ];
    if(sql.includes('FROM agentsam_workflow_edges'))return[
      {workflow_id:'wf_test',from_node_key:'start',to_node_key:'out'},
    ];
    return[];
  });
  const report=await inspectUniversalRegistry(db,catalog);
  assert.equal(report.commands.database_count,null);
  assert.equal(report.commands.source_count,1);
  assert.equal(report.tools.matched,1);
  assert.equal(report.skills.database_count,null);
  assert.equal(report.skills.source_count,1);
  assert.ok(calls.every(x=>!x.sql.includes("FROM agentsam_skill")&&!x.sql.includes("FROM agentsam_commands")));
  assert.equal(report.workflows.definitions[0].entry_valid,true);
  assert.equal(report.workflows.definitions[0].dangling_edges,0);
  assert.equal(report.execution_history.workflow_runs,null);
  assert.equal(report.execution_history.hook_executions,null);
  assert.ok(calls.every(x=>/^\s*SELECT\b/i.test(x.sql)));
  assert.ok(calls.every(x=>!x.sql.includes('FROM agentsam_workflow_runs')));
  assert.ok(calls.every(x=>!x.sql.includes('FROM agentsam_hook_execution')));
  assert.ok(calls.every(x=>!x.sql.includes('FROM agentsam_scripts')));
});
test('hook registry and receipts are account-scoped without legacy tenant/workspace/user identifiers',async()=>{
  const {db,calls}=fixture(sql=>{
    if(sql.includes('FROM agentsam_workflow_runs'))return[{n:5}];
    if(sql.includes('FROM agentsam_hook_execution WHERE account_id=?'))return[{n:7}];
    if(sql.includes('FROM agentsam_hook WHERE account_id=?'))return[{hook_key:'hook_1',event_type:'workflow.completed',handler_type:'workflow',is_active:1}];
    if(sql.includes('FROM agentsam_skill WHERE'))return[
      {id:'skill_owned',file_path:'skills/sdk/SKILL.md',content_checksum:'checksum',npm_package_name:'@inneranimalmedia/agentsam-sdk',npm_version:'2.6.18',is_published:0,is_active:1},
      {id:'skill_custom',file_path:'',is_active:1,is_published:0},
    ];
    if(sql.includes('FROM agentsam_commands WHERE'))return[{slug:'workspace-action',is_active:1}];
    return[];
  });
  const report=await inspectUniversalRegistry(db,catalog,{
    accountId:'acc_1',tenantId:'tenant_2',workspaceId:'ws_3',userId:'user_4',
  });
  assert.equal(report.execution_history.workflow_runs,5);
  assert.equal(report.execution_history.hook_executions,7);
  assert.equal(report.skills.database_count,2);
  assert.equal(report.skills.observed_source_path_matches,1);
  assert.equal(report.skills.published_database_count,0);
  assert.equal(report.commands.database_count,1);
  assert.ok(calls.some(x=>x.sql.includes('FROM agentsam_skill WHERE account_id=?')&&x.values[0]==='acc_1'));
  assert.ok(calls.some(x=>x.sql.includes('FROM agentsam_commands WHERE tenant_id=? AND workspace_id=?')&&x.values.join(',')==='tenant_2,ws_3'));
  assert.ok(calls.every(x=>!/_next|legacy_snapshot/.test(x.sql)));
  assert.ok(calls.some(x=>x.sql.includes('FROM agentsam_scripts WHERE tenant_id=? AND workspace_id=?')&&x.values[0]==='tenant_2'));
  assert.ok(calls.some(x=>x.sql.includes('FROM agentsam_hook WHERE account_id=?')&&x.values[0]==='acc_1'));
  assert.ok(calls.some(x=>x.sql.includes('FROM agentsam_hook_execution WHERE account_id=?')&&x.values[0]==='acc_1'));
  assert.ok(calls.every(x=>!x.sql.includes('FROM agentsam_hook WHERE tenant_id=?')));
  assert.ok(calls.every(x=>!x.sql.includes('FROM agentsam_hook_execution WHERE tenant_id=?')));
  assert.ok(calls.some(x=>x.sql.includes('FROM agentsam_workflow_runs WHERE account_id=?')&&x.values[0]==='acc_1'));
  assert.ok(calls.some(x=>x.sql.includes('FROM agentsam_hook_execution WHERE account_id=?')&&x.values[0]==='acc_1'));
});

test('source operations, RC keys and local workflows do not imply deployed registrations',async()=>{
  const source={...catalog,tools:[
    {id:'local.operation',kind:'sam_operation',database_key:null},
    {id:'agentsam.rc.fs.read',kind:'mcp_tool',database_key:'agentsam.rc.fs.read'},
    {id:'mcp:agentsam-rc:rc.terminal.run',kind:'mcp_tool',database_key:null}
  ],workflows:[{workflow_key:'distribution-npm',revision:1,source:'.agentsam/workflows/distribution-npm.json',step_count:3,scope_type:'workspace_source'}]};
  const {db}=fixture(sql=>sql.includes('FROM agentsam_tools')?[
    {tool_key:'local.operation',is_active:1},{tool_key:'agentsam.rc.fs.read',is_active:1},{tool_key:'account-only.tool',is_active:0}
  ]:[]);
  const report=await inspectUniversalRegistry(db,source);
  assert.equal(report.tools.source_catalog_count,3);
  assert.equal(report.tools.d1_expected_count,1);
  assert.deepEqual(report.tools.source_missing_in_d1,[]);
  assert.deepEqual(report.tools.observed_declared_operation_matches,['local.operation']);
  assert.deepEqual(report.tools.database_not_in_source,['account-only.tool']);
  assert.equal(report.workflows.source_count,1);
  assert.equal(report.workflows.database_count,0);
  assert.equal(report.workflows.local_definitions[0].key,'distribution-npm');
});

test('live platform summary separates exact D1 MCP mappings from declared and local workflow counts',()=>{
  const source={...catalog,counts:{tools:2,workflows:1},tools:[
    {id:'local.operation',kind:'sam_operation',database_key:null},
    {id:'agentsam.rc.fs.read',kind:'mcp_tool',database_key:'agentsam.rc.fs.read'}
  ],workflows:[{workflow_key:'distribution-npm',revision:1}]};
  const rows=[{family:'tool',key:'agentsam.rc.fs.read',active:1,revision:null},
    {family:'tool',key:'remote-only',active:0,revision:null},
    {family:'workflow',key:'hosted.graph',active:1,revision:2}];
  const report=summarizeLiveRegistry(source,rows);
  assert.equal(report.tools.database_count,2);
  assert.equal(report.tools.active_database_count,1);
  assert.equal(report.tools.observed_mcp_keys,1);
  assert.deepEqual(report.tools.database_keys_not_in_source,['remote-only']);
  assert.equal(report.workflows.source_local_definition_count,1);
  assert.equal(report.workflows.active_revision_count,1);
  assert.deepEqual(report.workflows.key_revision_overlaps,[]);
  assert.equal(report.records,undefined);
  assert.throws(()=>summarizeLiveRegistry(source,[{family:'account',key:'private',active:1}]),/live_registry_row_invalid/);
});

test('operator aggregate inventory uses exactly seven canonical tables and rejects incomplete evidence',()=>{
  const expected=['agentsam_commands','agentsam_skill','agentsam_tools','agentsam_scripts','agentsam_hook','agentsam_rules_document','agentsam_workflows'];
  assert.deepEqual(REGISTRY_INVENTORY_QUERIES.map(q=>q.table),expected);
  const rows=REGISTRY_INVENTORY_QUERIES.map(q=>({success:true,results:[{family:q.family,total:2,active:1}]}));
  const result=summarizeRegistryInventory(rows);
  assert.equal(result.families.skills.table,'agentsam_skill');
  assert.equal(result.families.skills.active,1);
  assert.throws(()=>summarizeRegistryInventory(rows.slice(1)),/inventory_invalid/);
  assert.throws(()=>summarizeRegistryInventory(rows.map((r,i)=>i===1?{success:false}:r)),/inventory_invalid:skills/);
});
