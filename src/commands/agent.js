/** User-facing agent entrypoint. Protocol-specific discovery/execution stays with its adapter. */
import { fetchAcpRegistry, runAcp } from './acp.js';
import { runA2a } from './a2a.js';
const HELP='AgentSam · Agents\n  agentsam agent list [--registry] [--json]\n  agentsam agent discover <origin-or-card-url> [--json]\n  agentsam agent run --prompt <text> [--model <id>] [--json]\n  agentsam agent run --protocol acp --trust-agent --prompt <text> -- <program> [args...]\n  agentsam agent run --protocol a2a <endpoint> --prompt <text> [--stream|--async]\n';
export async function runAgent(argv=[],options={}){
  const write=options.write||((s)=>process.stdout.write(s));
  const sub=argv[0]||'list';
  if(sub==='help'||argv.includes('--help')||argv.includes('-h')){write(HELP);return 0;}
  if(sub==='list'){
    if(argv.slice(1).some(x=>!['--registry','--json'].includes(x)))throw new TypeError('Unknown agent list option');
    const agents=[{id:'agentsam',name:'AgentSam',protocol:'native',execution:'agentsam exec'}];
    if(argv.includes('--registry'))for(const row of await fetchAcpRegistry(options.fetchImpl))agents.push({id:row.id,name:row.name,version:row.version,protocol:'acp',distribution:row.distribution});
    if(argv.includes('--json'))write(JSON.stringify(agents,null,2)+'\n');
    else write(agents.map(a=>a.id+'  '+a.protocol+'  '+a.name).join('\n')+'\nDiscover remote agents: agentsam agent discover <url>\n');
    return 0;
  }
  if(sub==='discover')return runA2a(['discover',...argv.slice(1)],options);
  if(sub==='run'){
    const args=argv.slice(1);
    let protocol='native';
    if(args[0]==='--protocol'){protocol=args[1];args.splice(0,2);}
    if(protocol==='acp')return runAcp(['connect',...args],options);
    if(protocol==='a2a')return runA2a(['send',...args],options);
    if(protocol!=='native')throw new TypeError('Unknown agent protocol');
    const {runShell}=await import('./shell.js');
    const result=await (options.runShell||runShell)(['--exec',...args],{...options,interactive:false});
    return result?.ok===false?1:0;
  }
  throw new TypeError('Unknown agent command: '+sub);
}
