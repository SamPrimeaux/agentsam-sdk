import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { AgentSamDiagnosticError } from '../errors/diagnostic.js';
import { validateMemoryInput } from '../memory/commit.js';
import { studioRequest } from '../remote-control/studio-client.js';

// Validation and the hash specification live in the shared memory commit
// core (src/memory/commit.js); the CLI is one consumer, not a second copy.
const HELP = [
  'AgentSam account memory (local code index is separate)',
  'agentsam memory remote doctor [--json]',
  'agentsam memory remote search "query" [--key decision:cms:authority] [--project-id ID] [--json]',
  'agentsam memory remote commit --key decision:cms:authority --title "CMS authority" --file decision.md [--apply] [--json]',
  'Writes are dry runs unless --apply is supplied. Uses your existing agentsam login; no separate MCP sign-in.',
].join('\n');

function parse(argv) {
  const args = argv[0] === 'remote' ? argv.slice(1) : argv;
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    help:{type:'boolean',short:'h'}, json:{type:'boolean'}, query:{type:'string'},
    key:{type:'string'}, type:{type:'string'}, title:{type:'string'},
    content:{type:'string'}, file:{type:'string'}, tags:{type:'string'},
    'project-id':{type:'string'}, 'repository-id':{type:'string'},
    'source-ref':{type:'string'}, source:{type:'string'},
    sensitivity:{type:'string'}, apply:{type:'boolean'}, eager:{type:'boolean'},
    'top-k':{type:'string'}
  } });
  return { verb:positionals[0]||'help', rest:positionals.slice(1), values };
}
function fail(code, kind='usage_error'){
  throw new AgentSamDiagnosticError({source:'agentsam-sdk',kind,code,message:code});
}
export async function runMemory(argv=[], dependencies={}) {
  const {verb,rest,values:v}=parse(argv);
  const write=dependencies.write || (s=>process.stdout.write(s));
  if(v.help || verb==='help') { write(HELP+'\n'); return {help:true}; }
  if(!['doctor','search','commit'].includes(verb)) fail('memory_remote_unknown_command');
  // The application host owns account identity, memory validation and projection.
  // Never resolve a second MCP connection or hand a provider token to the CLI.
  const request=dependencies.request || studioRequest;
  const call=async (suffix, options={}) => {
    const result=await request('/api/settings/memory'+suffix,{ home:dependencies.home, ...options });
    if(result?.ok!==true) fail(result?.error || 'memory_remote_backend_failed','runtime_error');
    return result;
  };
  let output;
  if(verb==='doctor') {
    output=await call('/doctor');
  } else if(verb==='search') {
    const query=String(v.query||rest.join(' ')).trim(), key=String(v.key||'').trim();
    if(!query&&!key) fail('memory_remote_query_or_key_required');
    const topK=v['top-k']===undefined ? 8:Number(v['top-k']);
    if(!Number.isInteger(topK)||topK<1||topK>20) fail('memory_remote_top_k_invalid');
    const params=new URLSearchParams({limit:String(topK)});
    if(query) params.set('q',query);
    if(key) params.set('key',key);
    if(v['project-id']) params.set('project_id',v['project-id']);
    if(v['repository-id']) params.set('repository_id',v['repository-id']);
    output=await call('/search?'+params);
  } else {
    if(rest.length) fail('memory_remote_commit_unknown_positionals');
    const key=String(v.key||'').trim(), title=String(v.title||'').trim();
    if(!key||!title) fail('memory_remote_key_and_title_required');
    if(v.content&&v.file) fail('memory_remote_use_content_or_file');
    let body=String(v.content||'');
    if(v.file){
      const file=path.resolve(v.file), stat=await fs.stat(file);
      if(!stat.isFile()||stat.size>65536) fail('memory_remote_file_too_large_or_invalid');
      body=await fs.readFile(file,'utf8');
    }
    if(Buffer.byteLength(body,'utf8')>65536) fail('memory_remote_content_too_large');
    const candidate={
      key,
      type:v.type||key.split(':')[0],
      title,
      content:body,
      tags:v.tags?v.tags.split(',').map(x=>x.trim()).filter(Boolean):[],
      sensitivity:v.sensitivity||'normal',
    };
    const normalized=validateMemoryInput(candidate);
    if(!normalized){
      // The shared validator answers yes/no; name the first field it rejects so the
      // caller learns what to change. The rules themselves stay in one place.
      for(const [field,code] of [
        ['key','memory_remote_key_format_invalid'],
        ['type','memory_remote_type_invalid'],
        ['title','memory_remote_title_invalid'],
        ['content','memory_remote_content_invalid'],
      ]) if(!validateMemoryInput({[field]:candidate[field]},{partial:true})) fail(code);
      fail('memory_remote_validation_failed');
    }
    const params={...normalized,
      idempotencyKey:'cli_'+createHash('sha256').update(JSON.stringify([normalized.key,normalized.title,normalized.content,normalized.tags,normalized.sensitivity,v['project-id']||null,v['repository-id']||null])).digest('hex').slice(0,32),
      ...(v['source-ref']?{sourceRef:v['source-ref']}:{}),
      ...(v['project-id']?{projectId:v['project-id']}:{}),
      ...(v['repository-id']?{repositoryId:v['repository-id']}:{})};
    if(!v.apply) {
      output={ok:true,dry_run:true,action:'validated_only',key:normalized.key};
    } else {
      if(v.eager) fail('memory_remote_eager_not_supported_projection_is_queued');
      if(v.source && v.source!=='agentsam-cli') fail('memory_remote_source_not_client_selectable');
      output=await call('',{method:'POST',body:params});
      output={...output,dry_run:false,action:output.noop?'unchanged':'committed'};
    }
  }
  write(JSON.stringify(output,null,2)+'\n');
  return output;
}

