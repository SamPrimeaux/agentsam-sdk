#!/usr/bin/env node
/** Local reproducible source registry projection. No D1/token side effects. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildUniversalSource } from '../../src/registry/universal-source.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const files={
  'protocol/registry/universal-catalog.v1.json':null,
  'migrations/d1/generated/20261123_portable_cli_seed.sql':null,
  'migrations/d1/generated/20261123_source_skill_seed.sql':null,
};
const data=buildUniversalSource({root});
files['protocol/registry/universal-catalog.v1.json']=JSON.stringify(data,null,2)+'\n';
files['migrations/d1/generated/20261123_portable_cli_seed.sql']='-- Retired source staging artifact. No executable SQL. Portable CLI offers live in protocol/registry/universal-catalog.v1.json; workspace actions remain in agentsam_commands.\n';
files['migrations/d1/generated/20261123_source_skill_seed.sql']='-- Retired source staging artifact. No executable SQL. Shared skill offers live in skills/catalog.json; account skills remain in agentsam_skill.\n';
const check=process.argv.includes('--check');
const write=process.argv.includes('--write');
if(check&&write)throw new Error('choose --check OR --write');
if(write) {
  for(const [name,content] of Object.entries(files)){
    fs.mkdirSync(path.dirname(path.join(root,name)),{recursive:true});
    fs.writeFileSync(path.join(root,name),content,'utf8');
  }
} else if(check) {
  for(const [name,content] of Object.entries(files)){
    const target=path.join(root,name);
    const actual=fs.existsSync(target)?fs.readFileSync(target,'utf8'):'';
    if(actual!==content) {
      let offset=0;
      while(offset<actual.length && offset<content.length && actual[offset]===content[offset]) offset++;
      const start=Math.max(0,offset-96),end=offset+160;
      console.error('[universal-registry] drift detail '+JSON.stringify({
        file:name,offset,actualLength:actual.length,generatedLength:content.length,
        committed:actual.slice(start,end),generated:content.slice(start,end),
      }));
      throw new Error('universal_registry_generated_artifact_drift:'+name);
    }
  }
}
const report=JSON.stringify({schema:data.schema,counts:data.counts,mode:write?'write':check?'check':'preview',
  evidence:{command_artifact_verification:'not_evaluated_by_source_projection',
    source_commands:data.commands.length,
    sam_operations:data.tools.filter(t=>t.kind==='sam_operation').length,
    source_registered_sam_handlers:data.tools.filter(t=>t.source_handler_registered===true).length,
    rc_mcp_tools:data.tools.filter(t=>t.kind==='mcp_tool').length,
    local_workflows:data.workflows.length,live_account_state:'not_queried'},
  note:'Source declarations catalogued. Publication, installation, account activation and execution are verified independently.'},null,2);
// npm pack --json uses stdout as a machine-readable tarball list.
// Lifecycle hooks must never contaminate it with our own JSON or progress.
if (write || check) console.error('[universal-registry] ' + report);
else console.log(report);
