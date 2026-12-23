import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { SettingsMachinesPanel, settingsMachineAggregateStatus, settingsMachineCheckedConnection, settingsMachineProbeFailure, settingsMachineStatus } from '../dist/frontend/index.js';
const now=10000;
const paired={runtimeAdapter:'agentsamd',activeCredentials:1,endpointUrl:null,isActive:false,health:'unreachable',healthCheckedAt:null};
const machine={status:'ready'};
test('machine status never treats local pairing as remotely online',()=>{
 assert.equal(typeof SettingsMachinesPanel,'function');
 assert.equal(settingsMachineStatus(machine,paired,now),'Paired · local only');
 assert.equal(settingsMachineStatus({status:'provisioning'},{...paired,activeCredentials:0},now),'Waiting for pairing');
 assert.equal(settingsMachineStatus(machine,{...paired,activeCredentials:0},now),'Not paired');
 const configured={...paired,endpointUrl:'https://device.example.test',isActive:true};
 assert.equal(settingsMachineStatus(machine,{...configured,isActive:false},now),'Disabled');
 assert.equal(settingsMachineStatus(machine,{...configured,health:'healthy',healthCheckedAt:now-30},now),'Reported online');
 assert.equal(settingsMachineStatus(machine,{...configured,health:'healthy',healthCheckedAt:now-601},now),'Not verified');
 assert.equal(settingsMachineStatus(machine,configured,now),'Offline');
});
test('setup copies before advancing and verifies using the account host, not a device token in the browser',async()=>{
 const source=await readFile(new URL('../src/frontend/machines.tsx',import.meta.url),'utf8');
 const host=await readFile(new URL('../../../apps/local-studio/frontend/src/components/runtime/MachinesPanel.tsx',import.meta.url),'utf8');
 const client=await readFile(new URL('../../../apps/local-studio/frontend/src/lib/machines/client.ts',import.meta.url),'utf8');
 const runtimePage=await readFile(new URL('../../../apps/local-studio/frontend/src/components/runtime/RuntimeManagerPage.tsx',import.meta.url),'utf8');
 assert.match(source,/await navigator\.clipboard\.writeText\(command\);setError\(''\);setStep\(1\)/);
 assert.match(source,/Paste this in Terminal/);
 assert.match(source,/window\.setInterval\(\(\)=>void refresh\(\),3500\)/);
 assert.match(host,/SettingsMachinesPanel host=\{host\}/);
 assert.match(host,/npx @inneranimalmedia\/agentsam-rc@latest remote/);
 assert.match(client,/operation: "runtime.verify"/);
 assert.match(client,/execution\?\.ok !== true/);
 assert.match(client,/class MachineProbeError/);
 assert.match(client,/value\.result\?\.connection_id !== connectionId/);
 assert.doesNotMatch(source,/const \[verified,/);
 assert.match(source,/agentsam:runtime-health-changed/);
 assert.match(runtimePage,/agentsam:runtime-health-changed/);
 assert.match(runtimePage,/healthyMachine\(machine\) \? "available"/);
 assert.doesNotMatch(host,/createSession|execos|samsmac|tinst_sams_imac/);
});

test('aggregate status describes the connection Check connection probes, not the first duplicate row',()=>{
 const stale={connectionId:'conn_stale',name:'Sam iMac',runtimeAdapter:'agentsamd',transport:'direct_https',endpointUrl:'https://stale.example',executionLane:'local',isDefault:true,isActive:true,priority:1,health:'unreachable',healthCheckedAt:now-30,activeCredentials:1,credentialLastUsed:null,tunnel:null};
 const live={...stale,connectionId:'conn_live',endpointUrl:'https://live.example',isDefault:false,priority:2,health:'healthy',healthCheckedAt:now-30};
 const dup={instanceId:'tinst_dup',name:'Sam iMac',status:'ready',hostname:null,platform:'darwin',arch:'arm64',substrate:'host',lastSeenAt:now,connections:[stale,live],...stale};
 // Both are checkable; the checked connection is the first checkable one and
 // aggregate follows it rather than a non-checkable first row.
 const localOnly={...stale,connectionId:'conn_local_only',endpointUrl:null,health:'unknown',healthCheckedAt:null};
 const mixed={...dup,connections:[localOnly,live],...localOnly};
 assert.equal(settingsMachineCheckedConnection(mixed).connectionId,'conn_live');
 assert.equal(settingsMachineAggregateStatus(mixed,now),'Reported online');
 assert.equal(settingsMachineCheckedConnection(dup).connectionId,'conn_stale');
});
test('probe failures keep typed fields and plain-English copy',()=>{
 const failure=settingsMachineProbeFailure(Object.assign(new Error('x'),{
   reason:'device_credential_invalid',retryable:false,remediation:'reenroll_device',
   connectionId:'conn_live',checkedAt:now,
 }),'conn_live');
 assert.equal(failure.retryable,false);
 assert.equal(failure.remediation,'reenroll_device');
 assert.match(failure.message,/rejected the credential/);
 const retryable=settingsMachineProbeFailure(Object.assign(new Error('x'),{
   reason:'endpoint_unreachable',retryable:true,remediation:'check_device_online',
 }),'conn_live');
 assert.equal(retryable.retryable,true);
 assert.match(retryable.message,/could not reach the device/);
});
test('inline probe result names the connection, retries only when retryable, and offers remediation',async()=>{
 const source=await readFile(new URL('../src/frontend/machines.tsx',import.meta.url),'utf8');
 assert.match(source,/probeResult\.failure\.retryable&&checkable/);
 assert.match(source,/remediationLabel\(probeResult\.failure\)/);
 assert.match(source,/last checked/);
 assert.match(source,/connection verified/);
 assert.doesNotMatch(source,/That didn't work/);
});
