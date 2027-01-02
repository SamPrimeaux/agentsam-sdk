/** Presentation only. Approval authority remains in the existing ACP endpoint. */
export type ApprovalPresentationInput = {
  actionSummary?: string; toolName?: string; toolKey?: string; handlerKey?: string;
  pluginKey?: string; pluginName?: string; provider?: string; riskLevel?: string; sanitizedInput?: Record<string, unknown>;
  status?: string; expiresAt?: number; decidedAt?: number; createdAt?: number;
};
type Detail = { label: string; value: string };
const fieldLabels: Record<string,string> = {
  connection_id:"Machine connection", lane:"Execution lane", runtime_adapter:"Runtime",
  operation:"Operation", cwd:"Working directory", path:"File or resource",
  new_path:"Destination", timeout_ms:"Timeout (ms)", command_chars:"Command length",
  command_sha256:"Command fingerprint", content_bytes:"Content size (bytes)", content_sha256:"Content fingerprint",
  expected_sha256:"Expected fingerprint", repository:"Repository", repo:"Repository",
  account:"Account", account_id:"Account", provider:"Provider", branch:"Branch", ref:"Ref",
  endpoint_url:"Endpoint", public_url:"URL", tool:"Tool", tool_name:"Tool",
  instance_id:"Runtime instance", job_id:"Job", new_text_chars:"Replacement length",
  old_text_chars:"Original length", old_text_sha256:"Original fingerprint", new_text_sha256:"Replacement fingerprint",
};
const primaryKeys = ["cwd","path","new_path","repository","repo","branch","ref","account","provider","endpoint_url","public_url"];
function label(key:string): string {
  return fieldLabels[key] || key.replace(/([a-z])([A-Z])/g,"$1 $2").replace(/[_.-]+/g," ").replace(/^./,c=>c.toUpperCase());
}
function scalar(value:unknown): string | undefined {
  if (typeof value==="string") return value.length>1000 ? value.slice(0,1000)+"… (truncated)" : value;
  if (typeof value==="number" && Number.isFinite(value)) return String(value);
  if (typeof value==="boolean") return value ? "Yes" : "No";
  return undefined;
}
function detailRows(input:Record<string,unknown>): Detail[] {
  const rows:Detail[]=[];
  function walk(value:unknown,key:string,depth:number) {
    if (rows.length>=60 || depth>3 || /(?:password|secret|credential|token|authorization|cookie|private.?key)/i.test(key)) return;
    const valueString=scalar(value);
    if (valueString!==undefined && valueString.trim()) { rows.push({label:label(key),value:valueString}); return; }
    if (Array.isArray(value)) { value.slice(0,15).forEach((entry,i)=>walk(entry,key+" "+(i+1),depth+1)); return; }
    if (value && typeof value==="object") Object.entries(value).forEach(([k,v])=>walk(v,key+" / "+k,depth+1));
  }
  Object.entries(input).forEach(([key,value])=>{if (key!=="command") walk(value,key,0)});
  return rows;
}
export function presentApproval(item:ApprovalPresentationInput) {
  const input=item.sanitizedInput && typeof item.sanitizedInput==="object" && !Array.isArray(item.sanitizedInput) ? item.sanitizedInput : {};
  const operation=scalar(input.operation) || item.handlerKey || item.toolKey || item.toolName || "";
  const terminal=/terminal[._]|rc[._]terminal/.test(operation);
  const command=typeof input.command==="string" ? input.command : undefined;
  const title=terminal && (operation==="terminal.execute" || /terminal_(local|remote|sandbox)$/.test(operation)) ? "Run a terminal command" :
    (item.toolName || item.toolKey || "Review an action");
  const summary=item.actionSummary || "No action summary provided.";
  const risk=String(item.riskLevel || "").toLowerCase();
  const riskLabel=["low","medium","high","critical"].includes(risk)?risk[0].toUpperCase()+risk.slice(1)+" risk":"Risk not specified";
  const status=item.status || "pending";
  const statusLabel=({pending:"Awaiting decision",approved:"Approved",denied:"Denied",expired:"Expired",cancelled:"Cancelled"} as Record<string,string>)[status] || "Review unavailable";
  const primary=primaryKeys.flatMap(key=>{const value=scalar(input[key]);return value!==undefined && value.trim()?[{label:label(key),value}]:[];});
  const extras=detailRows(input).filter(row=>!primary.some(other=>other.label===row.label&&other.value===row.value));
  const identity = [item.pluginKey, item.pluginName, item.provider, scalar(input.provider), item.toolKey, item.toolName, operation].filter(Boolean).join(" ").toLowerCase();
  const resourceKind = terminal ? "terminal" : /github/.test(identity) ? "github" : /cloudflare/.test(identity) ? "cloudflare" : /gmail|email|(?:^|[._ -])mail(?:$|[._ -])/.test(identity) ? "mail" : /stripe/.test(identity) ? "stripe" : /browser|web[._ ]/.test(identity) ? "browser" : /database|d1[._ ]|sql[._ ]/.test(identity) ? "database" : /filesystem|files?[._ ]/.test(identity) ? "files" : "other";
  const resourceLabel = item.pluginName || ({ terminal:"Terminal",github:"GitHub",cloudflare:"Cloudflare",mail:"Mail",stripe:"Stripe",browser:"Browser",database:"Database",files:"Files",other:item.pluginKey || item.provider || "AgentSam" })[resourceKind];
  return {resourceKind,resourceLabel,title,summary,terminal,command,commandUnavailable:terminal && operation==="terminal.execute" && !command,
    risk,riskLabel,status,statusLabel,primary,extras,operation};
}

