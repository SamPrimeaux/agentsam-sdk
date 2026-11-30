import test from "node:test";
import assert from "node:assert/strict";
import {evaluateAccountToolPolicy} from "../backend/worker/account-policy.js";
const tool={connector_access_class:"read",risk_level:"low",requires_approval:0,requires_confirmation:0,plugin_transport:"remote_jsonrpc"};
const policy={approval_mode:"auto",mcp_enabled:1,network_enabled:1,max_tool_risk:"medium"};
const grant={is_allowed:1,preference:"allow",requires_approval:0};
test("automatic mode requires an explicit eligible grant",()=>{
 assert.deepEqual(evaluateAccountToolPolicy(policy,tool,[]),{allowed:true,needsApproval:true});
 assert.deepEqual(evaluateAccountToolPolicy(policy,tool,[grant]),{allowed:true,needsApproval:false});
 assert.equal(evaluateAccountToolPolicy({...policy,approval_mode:"ask"},tool,[grant]).needsApproval,true);
 assert.equal(evaluateAccountToolPolicy({...policy,approval_mode:"custom"},tool,[grant]).needsApproval,true);
});
test("account denies, explicit denies and mandatory approvals are not bypassed",()=>{
 assert.equal(evaluateAccountToolPolicy({...policy,mcp_enabled:0},tool,[grant]).allowed,false);
 assert.equal(evaluateAccountToolPolicy({...policy,network_enabled:0},tool,[grant]).allowed,false);
 assert.equal(evaluateAccountToolPolicy(policy,{...tool,risk_level:"high"},[grant]).allowed,false);
 assert.equal(evaluateAccountToolPolicy(policy,tool,[{...grant,is_allowed:0}]).allowed,false);
 assert.equal(evaluateAccountToolPolicy(policy,tool,[{...grant,requires_approval:1}]).needsApproval,true);
});
