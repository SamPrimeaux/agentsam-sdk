#!/usr/bin/env node
/** Opt-in platform-only live inventory. Never called by the generator/prepack. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { buildUniversalSource } from '../../src/registry/universal-source.js';
import { summarizeLiveRegistry, REGISTRY_INVENTORY_QUERIES, summarizeRegistryInventory } from '../../src/registry/universal-reconcile.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const argv=process.argv.slice(2);
if(argv.includes('--help')){
  console.log('Usage: npm run registry:universal:live -- --config <wrangler config> --database <binding-or-name> [--wrangler <executable>] [--details] [--inventory]');
  process.exit(0);
}
const opts={};
for(let i=0;i<argv.length;i++){
  const flag=argv[i];
  if(flag==='--details'){opts.details=true;continue;}
  if(flag==='--inventory'){opts.inventory=true;continue;}
  if(!['--config','--database','--wrangler'].includes(flag)||!argv[i+1]||argv[i+1].startsWith('--'))throw Error('invalid_live_registry_args');
  opts[flag.slice(2)]=argv[++i];
}
if(!opts.config||!/^[A-Za-z0-9_-]{1,160}$/.test(opts.database||''))throw Error('explicit_wrangler_config_and_database_required');
const config=fs.realpathSync(opts.config);
if(!/^wrangler\.(jsonc|json|toml)$/.test(path.basename(config))||!fs.statSync(config).isFile())throw Error('invalid_wrangler_config');
const cwd=path.dirname(config);
const candidates=[path.join(cwd,'node_modules/.bin/wrangler'),path.join(cwd,'../node_modules/.bin/wrangler'),path.join(root,'node_modules/.bin/wrangler')];
const bin=opts.wrangler||candidates.find(p=>fs.existsSync(p))||'wrangler';
const sql="SELECT 'tool' AS family,tool_key AS key,is_active AS active,NULL AS revision FROM agentsam_tools WHERE account_id IS NULL UNION ALL SELECT 'workflow' AS family,workflow_key AS key,CASE WHEN lifecycle='active' THEN 1 ELSE 0 END AS active,revision FROM agentsam_workflows WHERE scope_type='platform' ORDER BY family,key,revision";
const query=sql=>JSON.parse(execFileSync(bin,['d1','execute',opts.database,'--remote','--json','--config',config,'--command',sql],{
  cwd,encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024,stdio:['ignore','pipe','pipe'],
}));
const result=query(sql);
if(!Array.isArray(result)||result.length!==1||result[0]?.success!==true||!Array.isArray(result[0].results))throw Error('live_registry_response_invalid');
const catalog=buildUniversalSource({root});
const report=summarizeLiveRegistry(catalog,result[0].results,{details:opts.details});
if(opts.inventory)report.inventory=summarizeRegistryInventory(query(REGISTRY_INVENTORY_QUERIES.map(q=>q.sql).join('; ')));
console.log(JSON.stringify(report,null,2));
