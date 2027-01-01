// A dedicated OAuth entrypoint for the existing plugin settings registry.
// No JS, no third-party assets, no financial data or credentials in the page.
import { handleAgenticCommerceRoutes } from './agentic-commerce-routes.js';
const PAGE = '/api/connections/stripe-link/start';
const html = (content,status=200) => new Response(content,{status,headers:{
  'content-type':'text/html; charset=utf-8','cache-control':'private, no-store','referrer-policy':'no-referrer',
  'content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://login.link.com; base-uri 'none'; frame-ancestors 'none'",
}});
const form = (connections = "") => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect Link · AgentSam</title><style>
  :root{color-scheme:light dark;font:16px system-ui}body{margin:0;padding:32px}main{max-width:540px;margin:6vh auto}
  h1{font-size:28px;margin:0 0 10px}p{line-height:1.5;color:gray}fieldset{border:1px solid #8885;border-radius:12px;margin:20px 0;padding:16px}
  label{display:flex;gap:12px;padding:12px 0;align-items:baseline}input{accent-color:#16a34a}button{border:0;border-radius:9px;padding:12px 20px;background:#137c43;color:white;font:inherit;font-weight:600;cursor:pointer}
  a{margin:0 14px;color:inherit}</style><main><h1>Connect Link</h1>
  ${connections}<p>Choose what AgentSam may request from your Link wallet. Link will show its own consent screen. Payment requests still require approval.</p>
  <form method="post" action="${PAGE}"><fieldset><legend>Permissions</legend>
  <label><input type="checkbox" name="payments" value="1" checked> Request purchase approvals</label>
  <label><input type="checkbox" name="financialActions" value="read_link_transactions"> Read Link purchase history</label>
  <label><input type="checkbox" name="financialActions" value="read_source_details"> Read connected account details</label>
  <label><input type="checkbox" name="financialActions" value="read_balances"> Read connected account balances</label>
  <label><input type="checkbox" name="financialActions" value="read_external_transactions"> Read connected bank and card transactions</label>
  </fieldset><p>External account data requires the Financial Connections registration. Access can be disconnected through AgentSam and Link.</p>
  <button type="submit">Continue to Link</button><a href="/admin/settings/customize?view=plugins">Cancel</a></form></main></html>`;
export async function handleLinkConnectPage(request,env,options){
  const url=new URL(request.url);
  if (url.pathname!==PAGE) return null;
  const principal=await options.resolvePrincipal();
  if(!principal?.userId||!principal?.accountId) return html('<h1>Sign in to AgentSam first.</h1>',401);
  if(request.method==='GET') {
    const response=await handleAgenticCommerceRoutes(new Request(url.origin+'/api/payments/agentic/connections'),env,{...options,resolvePrincipal:async()=>principal});
    const data=await response.json();
    const connections=response.ok && Array.isArray(data.connections)?data.connections:[];
    const management=connections.length?'<fieldset><legend>Your connected wallets</legend>'+connections.filter(c=>/^[A-Za-z0-9_-]{1,200}$/.test(c.id)).map((c,i)=>
      '<form method="post" action="'+PAGE+'"><input type="hidden" name="disconnect" value="'+c.id+'"><label>Wallet '+(i+1)+(c.enabled?'':' (disabled)')+'</label><button type="submit">Disconnect and revoke access</button></form>').join('')+'</fieldset>':'';
    return html(form(management));
  }
  if(request.method!=='POST') return html('<h1>Method not allowed</h1>',405);
  if(request.headers.get('origin')!==url.origin) return html('<h1>Request origin not allowed</h1>',403);
  const selection=await request.formData().catch(()=>null);
  if(!selection) return html('<h1>Invalid request. Return and retry.</h1>',400);
  const disconnect=selection.get('disconnect');
  const response=await handleAgenticCommerceRoutes(new Request(url.origin+'/api/payments/agentic/'+(disconnect?'disconnect':'connect'),{
    method:'POST',headers:{origin:url.origin,'content-type':'application/json'},
    body:JSON.stringify(disconnect?{connectionId:disconnect}:{payments:selection.get('payments')==='1',financialActions:selection.getAll('financialActions')}),
  }),env,{...options,resolvePrincipal:async()=>principal});
  if(!response.ok) return html('<h1>Link could not be connected</h1><p>Check that your application has been approved and the selected permissions are enabled, then retry.</p><a href="'+PAGE+'">Return</a>',response.status);
  if(disconnect) return new Response(null,{status:303,headers:{location:PAGE,'cache-control':'no-store','referrer-policy':'no-referrer'}});
  const {authorizeUrl}=await response.json();
  return new Response(null,{status:303,headers:{location:authorizeUrl,'cache-control':'no-store','referrer-policy':'no-referrer'}});
}
