import test from "node:test";
import assert from "node:assert/strict";
import {evaluateAccountToolPolicy} from "../backend/worker/account-policy.js";
const tool={connector_access_class:"read",risk_level:"low",requires_approval:1,requires_confirmation:1,plugin_transport:"remote_jsonrpc"};
const policy={approval_mode:"auto",mcp_enabled:1,network_enabled:1,terminal_enabled:1,max_tool_risk:"medium"};
test("automatic mode uses account policy, not legacy per-tool grants",()=>{
 assert.deepEqual(evaluateAccountToolPolicy(policy,tool),{allowed:true,needsApproval:false,reason:null});
 assert.equal(evaluateAccountToolPolicy({...policy,approval_mode:"ask"},tool).needsApproval,true);
 assert.equal(evaluateAccountToolPolicy({...policy,approval_mode:"custom"},tool).needsApproval,true);
 assert.equal(evaluateAccountToolPolicy({...policy,approval_mode:"custom",rules_json:'{"approval":{"mode":"auto"}}'},tool).needsApproval,false);
});
test("account restrictions and missing policy fail closed",()=>{
 assert.equal(evaluateAccountToolPolicy({...policy,mcp_enabled:0},tool).allowed,false);
 assert.equal(evaluateAccountToolPolicy({...policy,network_enabled:0},tool).allowed,false);
 assert.equal(evaluateAccountToolPolicy(policy,{...tool,risk_level:"high"}).allowed,false);
 assert.equal(evaluateAccountToolPolicy({...policy,terminal_enabled:0},{...tool,handler_key:"terminal.execute"}).allowed,false);
 assert.equal(evaluateAccountToolPolicy(null,tool).allowed,false);
});
