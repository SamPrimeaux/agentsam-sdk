import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
const require = createRequire(new URL("../package.json", import.meta.url));
const { JSDOM } = require("jsdom");
const React = require("react");
const { createRoot } = require("react-dom/client");
const compiled = buildSync({
  entryPoints: [fileURLToPath(new URL("../frontend/src/components/operations/OperationsControlPlanePage.tsx", import.meta.url))],
  bundle: true,
  write: false,
  format: "cjs",
  platform: "node",
  jsx: "automatic",
  packages: "external",
  define: { "import.meta.env.DEV": "false" },
}).outputFiles[0].text;
const module = { exports: {} };
const h = React.createElement;
// Isolate unrelated email domain UI; the actual webhook page, hooks and request adapter are compiled.
new Function("require", "module", "exports", compiled)(id => id === "@inneranimalmedia/agentsam-work/frontend"
  ? { CloudflareEmailManager: () => null, EmailOperationsSurface: () => h("div", null, "Email operations") }
  : require(id), module, module.exports);
const { OperationsControlPlanePage } = module.exports;
const destination = {
  id:"awh_fixture",name:"Workflow alerts",url:"https://receiver.fixture.net/hooks",
  auth:"none",secretConfigured:false,signatureHeader:"X-AgentSam-Signature",
  headers:[],events:["workflow.completed"],status:"active",lastDeliveryStatus:null,lastDeliveryAt:null,
};
const queuedRow = {
  id:"whd_fixture", event_type:"webhook.test",status:"queued",attempt_count:0,response_status:null,
  last_error_code:null,last_error_message:null,created_at_unix:100,last_attempt_at_unix:null,
  next_attempt_at_unix:100,delivery_completed_at_unix:null,
  attempt_id:null,attempt_number:null,attempt_status:null,attempt_response_status:null,
  response_preview:null,error_code:null,error_message:null,started_at_unix:null,completed_at_unix:null,
};
function json(value,status=200) { return Response.json(value,{status}); }

test("operations form handles failed read, retry, queue receipt and recorded HTTP outcome with real controls", async () => {
  const dom = new JSDOM("<main></main>", {url:"https://studio.fixture.net/admin/build?view=operations"});
  const previous = {window:globalThis.window,document:globalThis.document,fetch:globalThis.fetch,act:globalThis.IS_REACT_ACT_ENVIRONMENT};
  globalThis.window=dom.window;
  globalThis.document=dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT=true;
  let failedList=true;
  let failedHistory=false;
  let row=queuedRow;
  let testCalls=0;
  globalThis.fetch=async(path,init={})=>{
    if(path==="/api/operations/webhooks" && failedList) return json({ok:false,error:"database_unavailable"},503);
    if(path==="/api/operations/webhooks") return json({ok:true,webhooks:[destination]});
    if(path==="/api/operations/webhooks/events") return json({ok:true,events:[{value:"workflow.completed",label:"Workflow completed",default:true}]});
    if(path==="/api/operations/webhooks/awh_fixture/test" && init.method==="POST") {
      testCalls++;
      return json({ok:true,delivery:{id:"whd_fixture",status:"queued"}});
    }
    if(path==="/api/operations/webhooks/awh_fixture/deliveries" && failedHistory) return json({ok:false,error:"database_unavailable"},503);
    if(path==="/api/operations/webhooks/awh_fixture/deliveries") return json({ok:true,deliveries:[row]});
    assert.fail("Unexpected network request " + path);
  };
  const root=createRoot(dom.window.document.querySelector("main"));
  const content=()=>dom.window.document.body.textContent;
  const button=label=>Array.from(dom.window.document.querySelectorAll("button")).find(item=>item.textContent.trim()===label);
  try {
    await React.act(async()=>root.render(h(OperationsControlPlanePage)));
    assert.match(content(),/storage is temporarily unavailable/);
    assert.doesNotMatch(content(),/Automate your response to events/);
    assert.ok(button("Try again"));
    failedList=false;
    await React.act(async()=>button("Try again").click());
    assert.match(content(),/Workflow alerts/);
    await React.act(async()=>button("Test").click());
    assert.equal(testCalls,1);
    const dialog=()=>dom.window.document.querySelector('[role="dialog"]');
    assert.match(dialog().textContent,/Test delivery receipt/);
    assert.match(dialog().textContent,/whd_fixture/);
    assert.match(dialog().textContent,/Queued/);
    assert.doesNotMatch(dialog().textContent,/Delivered/);
    assert.ok(dialog().querySelector("table[aria-label='Webhook delivery history']"));
    row={...queuedRow,status:"delivered",attempt_count:1,response_status:202,attempt_id:"what_fixture",attempt_number:1,attempt_status:"succeeded",attempt_response_status:202,started_at_unix:100,completed_at_unix:101,delivery_completed_at_unix:101};
    await React.act(async()=>button("Refresh history").click());
    assert.match(dialog().textContent,/Delivered/);
    assert.match(dialog().textContent,/202/);
    await React.act(async()=>button("Close").click());
    failedHistory=true;
    await React.act(async()=>button("History").click());
    assert.match(dialog().textContent,/storage is temporarily unavailable/);
    assert.doesNotMatch(dialog().textContent,/No delivery attempts recorded yet/);
    failedHistory=false;
    await React.act(async()=>button("Refresh history").click());
    assert.match(dialog().textContent,/Delivered/);
    assert.equal(testCalls,1,"Refreshing history must never repeat a mutation");
  } finally {
    await React.act(async()=>root.unmount());
    dom.window.close();
    globalThis.window=previous.window;
    globalThis.document=previous.document;
    globalThis.fetch=previous.fetch;
    globalThis.IS_REACT_ACT_ENVIRONMENT=previous.act;
  }
});

test("operations offers inbound OpenAI configuration alongside existing outbound form", async () => {
  const dom=new JSDOM("<main></main>",{url:"https://studio.fixture.net/admin/settings/operations"});
  const previous={window:globalThis.window,document:globalThis.document,fetch:globalThis.fetch,act:globalThis.IS_REACT_ACT_ENVIRONMENT};
  globalThis.window=dom.window; globalThis.document=dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT=true;
  const receiver={...destination,id:"awh_in_fixture",name:"Org Safety",direction:"inbound",provider:"openai",auth:"hmac",url:"https://studio.fixture.net/api/webhooks/inbound/awh_in_fixture",events:["safety.warning_issued"],status:"pending"};
  globalThis.fetch=async(path)=>{
    if(path==="/api/operations/webhooks")return json({ok:true,webhooks:[receiver]});
    if(path==="/api/operations/webhooks/events")return json({ok:true,events:[{value:"workflow.completed",label:"Workflow completed",default:true}]});
    assert.fail("Unexpected network call: "+path);
  };
  const root=createRoot(dom.window.document.querySelector("main"));
  const button=label=>Array.from(dom.window.document.querySelectorAll("button")).find(item=>item.textContent.trim()===label);
  try {
    await React.act(async()=>root.render(h(OperationsControlPlanePage)));
    assert.match(dom.window.document.body.textContent,/Inbound \/ openai/);
    assert.match(dom.window.document.body.textContent,/Awaiting verification/);
    assert.equal(button("Test"),undefined);
    await React.act(async()=>button("Edit").click());
    assert.equal(dom.window.document.querySelector("#receiver-url").value,receiver.url);
    assert.equal(dom.window.document.querySelector("#provider-secret").type,"password");
    assert.equal(dom.window.document.querySelector("#inbound-events").value,"safety.warning_issued");
    assert.equal(dom.window.document.querySelector("#webhook-url"),null);
    await React.act(async()=>button("Cancel").click());
    await React.act(async()=>button("Create webhook").click());
    assert.ok(dom.window.document.querySelector("#webhook-url"));
    const direction=dom.window.document.querySelector("#webhook-direction");
    await React.act(async()=>{direction.value="inbound";direction.dispatchEvent(new dom.window.Event("change",{bubbles:true}));});
    assert.ok(dom.window.document.querySelector("#provider-secret"));
    assert.equal(dom.window.document.querySelector("#webhook-url"),null);
    assert.match(dom.window.document.body.textContent,/Save to generate a unique HTTPS receiver URL/);
  } finally {
    await React.act(async()=>root.unmount());dom.window.close();
    globalThis.window=previous.window;globalThis.document=previous.document;globalThis.fetch=previous.fetch;globalThis.IS_REACT_ACT_ENVIRONMENT=previous.act;
  }
});
