import assert from "node:assert/strict";
import test from "node:test";
import { confirmedSessionStop, projectExecutionTargets, projectRecordedSession } from "./execution-environment-projection.ts";
import type { SettingsMachine } from "@inneranimalmedia/agentsam-settings/frontend";
import type { IDEPluginRuntimeConnection } from "../../lib/work/remote-ide-workspace";

const machine = {
  instanceId:"instance_a",connectionId:"conn_a",name:"Dev Mac",provider:"local",runtimeAdapter:"agentsamd",
  executionLane:"local",endpointUrl:"https://device.invalid",transport:"direct_https",isDefault:true,isActive:true,
  priority:1,activeCredentials:1,health:"unreachable",healthCheckedAt:1,credentialLastUsed:null,
  status:"ready",hostname:"mac",platform:"darwin",arch:"arm64",substrate:"host",lastSeenAt:null,tunnel:null,
} satisfies SettingsMachine & {provider:string};
const evidence = {
  id:"conn_a",name:"Dev Mac",execution_lane:"local",provider:"local",provider_product:"agentsamd",substrate:"host",
  runtime_adapter:"agentsamd",transport:"direct_https",status:"ready",health_status:"unknown",default_root:null,
  operations:["runtime.verify"],
} satisfies IDEPluginRuntimeConnection;

test("target membership comes from registered machines even when discovery fails or contains a foreign target",()=>{
  const statusFor = () => "Connection check failed";
  const failed = projectExecutionTargets([machine],null,statusFor);
  assert.equal(failed.targets.length,1);
  assert.equal(failed.targets[0].operations,null);
  assert.equal(failed.targets[0].canVerify,true);
  assert.match(failed.capabilityError!,/could not/);
  const mixed = projectExecutionTargets([machine],[evidence,{...evidence,id:"foreign"}],statusFor);
  assert.equal(mixed.targets.length,1);
  assert.deepEqual(mixed.targets[0].operations,["runtime.verify"]);
});

test("wrong lane or adapter cannot confer capabilities; disabled or unpaired targets cannot verify",()=>{
  const statusFor = () => "Not verified";
  for (const off of [{...machine,isActive:false},{...machine,activeCredentials:0},{...machine,endpointUrl:null}]) {
    assert.equal(projectExecutionTargets([off], [evidence], statusFor).targets[0].canVerify,false);
  }
  const mismatch=projectExecutionTargets([machine],[{...evidence,execution_lane:"sandbox"}],statusFor);
  assert.equal(mismatch.targets[0].operations,null);
});

test("recorded session projection rejects malformed records and strips credentials",()=>{
  assert.equal(projectRecordedSession({id:"term_missing"}),null);
  const row=projectRecordedSession({id:"term_a",connection_id:"conn_a",status:"active",auth_token_hash:"hash",token:"private",metadata:{secret:"private"},cwd:"/work",created_at:123});
  assert.deepEqual(row,{id:"term_a",connectionId:"conn_a",status:"active",surface:null,spawnLevel:null,cwd:"/work",createdAt:123,updatedAt:null,closedAt:null});
});

test("stop success requires explicit confirmation by exact record id",()=>{
  assert.equal(confirmedSessionStop({ok:true,record:"closed",session_id:"term_a",release_confirmed:true},"term_a"),true);
  assert.equal(confirmedSessionStop({ok:true,record:"closed",session_id:"term_a",daemon_closed:true},"term_a"),false);
  assert.equal(confirmedSessionStop({ok:true,record:"closed",session_id:"term_wrong",release_confirmed:true},"term_a"),false);
});
