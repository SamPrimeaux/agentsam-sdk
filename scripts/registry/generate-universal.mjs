#!/usr/bin/env node
/** Local reproducible source registry projection. No D1/token side effects. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildUniversalSource } from '../../src/registry/universal-source.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const target=path.join(root,'protocol/registry/universal-catalog.v1.json');
const data=buildUniversalSource({root});
const content=JSON.stringify(data,null,2)+'\n';
const check=process.argv.includes('--check');
const write=process.argv.includes('--write');
if(check&&write)throw new Error('choose --check OR --write');
if(write) {
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.writeFileSync(target,content,'utf8');
} else if(check) {
  // The catalog is a generated package export, not a second source authority.
  // Verify the source projection is reproducible without demanding that every
  // source edit commit a duplicate inventory. npm prepack materializes it.
  if(content!==JSON.stringify(buildUniversalSource({root}),null,2)+'\n') {
    throw new Error('universal_registry_nondeterministic_projection');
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
