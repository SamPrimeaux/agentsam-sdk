/** Bounded Streamable HTTP MCP sessions for catalog-authorized plugins. */
import { EXECUTION_TIMEOUTS, mcpToolTimeoutMs } from '../../../../packages/runtime-protocol/src/timeouts.js';
const LIMIT=350_000;
const VERSIONS=new Set(['2025-11-25','2025-06-18','2025-03-26','2024-11-05']);
const PREFERRED='2025-11-25';
function boundedUrl(endpoint,resource) {
  const u=new URL(endpoint),r=new URL(resource);
  if(u.protocol!=='https:'||r.protocol!=='https:'||u.origin!==r.origin
    ||!(u.pathname===r.pathname||u.pathname.startsWith(r.pathname.replace(/\/$/,'')+'/'))||u.search||u.hash||u.username||u.password
    ||r.username||r.password||r.search||r.hash)throw new Error('plugin_mcp_endpoint_invalid');
  return u.toString();
}
function checkResponse(response) {
  if((response.status>=300&&response.status<400)||response.type==='opaqueredirect')throw new Error('plugin_mcp_redirect_rejected');
  if(!response.ok)throw new Error(response.status===401?'plugin_mcp_auth_expired':'plugin_mcp_http_'+response.status);
}
async function readRpc(response,id) {
  if(Number(response.headers.get('content-length')||0)>LIMIT)throw new Error('plugin_mcp_response_too_large');
  if(!response.body)throw new Error('plugin_mcp_result_missing');
  const sse=(response.headers.get('content-type')||'').includes('text/event-stream');
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let bytes=0,buffer='',data=[];
  const match=value=>{
    let payload;
    try{payload=JSON.parse(value)}catch{throw new Error('plugin_mcp_invalid_json')}
    if(payload?.jsonrpc!=='2.0')throw new Error('plugin_mcp_rpc_error');
    if(payload.id!==id)return undefined;
    if(payload.error)throw new Error('plugin_mcp_rpc_error');
    if(!Object.hasOwn(payload,'result'))throw new Error('plugin_mcp_result_missing');
    return {value:payload.result};
  };
  const consume=()=>{
    let nl;
    while((nl=buffer.indexOf('\n'))!==-1){
      const line=buffer.slice(0,nl).replace(/\r$/,'');buffer=buffer.slice(nl+1);
      if(line===''){
        const result=data.length?match(data.join('\n')):undefined;data=[];
        if(result)return result;
      }else if(line.startsWith('data:'))data.push(line.slice(5).replace(/^ /,''));
    }
  };
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      bytes+=value.byteLength;if(bytes>LIMIT)throw new Error('plugin_mcp_response_too_large');
      buffer+=decoder.decode(value,{stream:true});
      if(sse){const found=consume();if(found)return found.value;}
    }
    buffer+=decoder.decode();
    const found=sse?(consume()||(data.length?match(data.join('\n')):undefined)):match(buffer);
    if(!found)throw new Error('plugin_mcp_response_id_mismatch');
    return found.value;
  }finally{void reader.cancel().catch(()=>{});}
}
async function withMcpSession(endpoint,resource,accessToken,fetcher,operation,options={}) {
  const url=boundedUrl(endpoint,resource);
  if(accessToken!==null&&(typeof accessToken!=='string'||accessToken.length<12))throw new Error('plugin_mcp_token_missing');
  let session='',version='';
  const request=async(httpMethod,body,timeout=EXECUTION_TIMEOUTS.connectMs)=>{
    const headers={'content-type':'application/json',accept:'application/json, text/event-stream'};
    if(typeof accessToken==='string')headers.authorization='Bearer '+accessToken;
    if(session)headers['mcp-session-id']=session;
    if(version)headers['mcp-protocol-version']=version;
    const response=await fetcher(url,{method:httpMethod,redirect:'manual',headers,
      ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(timeout)});
    checkResponse(response);return response;
  };
  const rpc=async(name,args)=>{
    const id=crypto.randomUUID();
    const timeout=name==='tools/call'?mcpToolTimeoutMs(options.timeoutMs,args?.arguments?.timeout_ms):name==='tools/list'?EXECUTION_TIMEOUTS.discoveryMs:EXECUTION_TIMEOUTS.connectMs;
    const response=await request('POST',{jsonrpc:'2.0',id,method:name,params:args},timeout);
    if(name==='initialize'){
      const assigned=response.headers.get('mcp-session-id');
      if(assigned){if(!/^[\x21-\x7e]{1,512}$/.test(assigned))throw new Error('plugin_mcp_session_invalid');session=assigned;}
    }
    return readRpc(response,id);
  };
  try{
    const initialized=await rpc('initialize',{protocolVersion:PREFERRED,capabilities:{},clientInfo:{name:'AgentSam Studio',version:'1'}});
    if(!VERSIONS.has(initialized?.protocolVersion)||!initialized.capabilities||!initialized.serverInfo)throw new Error('plugin_mcp_initialize_invalid');
    version=initialized.protocolVersion;
    const notified=await request('POST',{jsonrpc:'2.0',method:'notifications/initialized'});
    if(notified.status!==202)throw new Error('plugin_mcp_notification_invalid');
    return await operation(rpc);
  }finally{
    if(session){
      // Best effort teardown. Never retry a tool call or redirect credentials.
      try{const response=await request('DELETE',undefined,EXECUTION_TIMEOUTS.teardownMs);void response.body?.cancel().catch(()=>{});}catch{}
    }
  }
}
export async function mcpRequest(endpoint,resource,accessToken,method,params={},fetcher=fetch,options={}) {
  return withMcpSession(endpoint,resource,accessToken,fetcher,rpc=>rpc(method,params),options);
}
export async function listRemoteMcpTools(endpoint,resource,token,fetcher=fetch) {
  return withMcpSession(endpoint,resource,token,fetcher,async rpc=>{
    const tools=[],cursors=new Set(),names=new Set();
    let cursor;
    for(let page=0;page<10;page++){
      const result=await rpc('tools/list',cursor?{cursor}:{});
      if(!Array.isArray(result?.tools)||tools.length+result.tools.length>150)throw new Error('plugin_mcp_tools_invalid');
      for(const tool of result.tools){
        if(typeof tool?.name!=='string'||!tool.name||names.has(tool.name))throw new Error('plugin_mcp_tools_invalid');
        names.add(tool.name);tools.push(tool);
      }
      cursor=result.nextCursor;
      if(cursor===undefined)return tools;
      if(typeof cursor!=='string'||!cursor||cursor.length>1024||cursors.has(cursor))throw new Error('plugin_mcp_cursor_invalid');
      cursors.add(cursor);
    }
    throw new Error('plugin_mcp_tools_invalid');
  });
}
export async function callRemoteMcpTool(endpoint,resource,token,name,args,fetcher=fetch,options={}) {
  const result=await mcpRequest(endpoint,resource,token,'tools/call',{name,arguments:args},fetcher,options);
  if(result.isError===true)throw new Error('plugin_mcp_tool_failed');
  return result.structuredContent??result.content??result;
}

/**
 * Google Workspace MCP uses stateless Streamable HTTP rather than the
 * initialize/session lifecycle used by generic remote MCP servers.
 * Keep this transport in the shared plugin MCP client so provider adapters
 * do not grow their own JSON-RPC implementations.
 */
const GOOGLE_MCP_PROTOCOL_VERSION = "2026-07-28";
const GOOGLE_MCP_CLIENT_INFO = Object.freeze({
  name: "AgentSam",
  version: "1.0.0",
});

function googleMcpMeta() {
  return {
    "io.modelcontextprotocol/protocolVersion": GOOGLE_MCP_PROTOCOL_VERSION,
    "io.modelcontextprotocol/clientInfo": GOOGLE_MCP_CLIENT_INFO,
    "io.modelcontextprotocol/clientCapabilities": {
      elicitation: { form: {} },
    },
  };
}

function parseGoogleMcpEventStream(body, requestId) {
  const messages = [];
  for (const block of String(body || "").split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    if (!data || data === "[DONE]") continue;
    try {
      messages.push(JSON.parse(data));
    } catch {
      // Ignore non-JSON SSE events; the matching JSON-RPC response is required.
    }
  }
  return messages.find((message) => String(message?.id) === String(requestId))
    || messages.find((message) => message?.result || message?.error)
    || null;
}

async function googleMcpRequest(endpoint, accessToken, method, params = {}, fetcher = fetch) {
  let url = null;
  try { url = new URL(boundedUrl(endpoint, endpoint)); } catch { url = null; }
  if (!url || url.protocol !== "https:" || url.hostname !== "gmailmcp.googleapis.com") {
    throw new Error("google_mcp_endpoint_invalid");
  }
  const token = String(accessToken || "").trim();
  if (!token) throw new Error("google_mcp_access_token_required");

  const id = globalThis.crypto?.randomUUID?.()
    || "gmcp_" + Math.random().toString(36).slice(2);
  const requestParams = {
    ...params,
    _meta: {
      ...(params?._meta && typeof params._meta === "object" ? params._meta : {}),
      ...googleMcpMeta(),
    },
  };
  const response = await fetcher(url.toString(), {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": GOOGLE_MCP_PROTOCOL_VERSION,
      "accept-language": "en-US",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: requestParams,
    }),
    signal: AbortSignal.timeout(30000),
  });

  const contentType = String(response.headers?.get?.("content-type") || "").toLowerCase();
  const body = await response.text();
  if (!response.ok) {
    const error = new Error("google_mcp_http_" + response.status);
    error.code = "google_mcp_http_error";
    error.status = response.status;
    error.details = body.slice(0, 1200);
    throw error;
  }

  let message;
  if (contentType.includes("text/event-stream")) {
    message = parseGoogleMcpEventStream(body, id);
  } else {
    try {
      message = JSON.parse(body);
    } catch {
      throw new Error("google_mcp_response_invalid_json");
    }
  }
  if (!message) throw new Error("google_mcp_response_missing");
  if (message.error) {
    const error = new Error(String(message.error.message || "google_mcp_rpc_error"));
    error.code = "google_mcp_rpc_error";
    error.rpcCode = message.error.code;
    error.details = message.error.data;
    throw error;
  }
  return message.result ?? {};
}

/** Fetch the provider's current tool catalog, including every cursor page. */
export async function listGoogleWorkspaceMcpTools(endpoint, accessToken, fetcher = fetch) {
  const discovery = await googleMcpRequest(endpoint, accessToken, "server/discover", {}, fetcher);
  const tools = [];
  let cursor = null;
  do {
    const page = await googleMcpRequest(
      endpoint,
      accessToken,
      "tools/list",
      cursor ? { cursor } : {},
      fetcher,
    );
    if (Array.isArray(page.tools)) tools.push(...page.tools);
    cursor = page.nextCursor || null;
  } while (cursor);
  return { discovery, tools };
}

/**
 * Invoke a provider-managed tool. Google may return input_required with an
 * opaque requestState; the caller persists that state in the existing
 * approval queue and retries with inputResponses after the user decides.
 */
export async function callGoogleWorkspaceMcpTool(
  endpoint,
  accessToken,
  toolName,
  args = {},
  options = {},
  fetcher = fetch,
) {
  const params = {
    name: String(toolName || "").trim(),
    arguments: args && typeof args === "object" ? args : {},
  };
  if (!params.name) throw new Error("google_mcp_tool_name_required");
  if (options.requestState) params.requestState = options.requestState;
  if (options.inputResponses) params.inputResponses = options.inputResponses;
  return googleMcpRequest(endpoint, accessToken, "tools/call", params, fetcher);
}

