import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { SettingsMachinesPanel, settingsMachineAggregateStatus, settingsMachineCheckedConnection, settingsMachineProbeFailure, settingsMachineStatus, settingsMachineEnrollmentMatch } from '../dist/frontend/index.js';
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
 assert.equal(settingsMachineStatus(machine,{...configured,health:'healthy',healthCheckedAt:now-30},now),'Verified online');
 assert.equal(settingsMachineStatus(machine,{...configured,health:'healthy',healthCheckedAt:now-301},now),'Paired · not verified');
 assert.equal(settingsMachineStatus(machine,configured,now),'Connection check failed');
 assert.equal(settingsMachineStatus(machine,{...configured,healthError:'machine_credentials_revoked',activeCredentials:0},now),'Access revoked');
 assert.equal(settingsMachineStatus(machine,{...configured,activeCredentials:0,expiredCredentials:1},now),'Pairing expired');
 // Server vocabulary wins over local derivation.
 assert.equal(settingsMachineStatus(machine,{...configured,connectionStatus:{code:'paired_local_only',label:'Paired · local only'}},now),'Paired · local only');
});
test('setup copies before advancing and verifies using the account host, not a device token in the browser',async()=>{
 const source=await readFile(new URL('../src/frontend/machines.tsx',import.meta.url),'utf8');
 const host=await readFile(new URL('../../../apps/local-studio/frontend/src/components/runtime/MachinesPanel.tsx',import.meta.url),'utf8');
 const client=await readFile(new URL('../../../apps/local-studio/frontend/src/lib/machines/client.ts',import.meta.url),'utf8');
 const runtimePage=await readFile(new URL('../../../apps/local-studio/frontend/src/components/runtime/RuntimeManagerPage.tsx',import.meta.url),'utf8');
 assert.match(source,/await navigator\.clipboard\.writeText\(command\);setError\(''\);setCopied\(true\)/);
 assert.match(source,/Generate pairing code/);
 assert.match(source,/Generate replacement code/);
 assert.match(host,/createEnrollment: name => createMachineEnrollment/);
 assert.match(host,/rotateEnrollment: connectionId => rotateMachineCredential\(connectionId, 900\)/);
 assert.match(host,/machineEnrollmentCommand\(origin, enrollment, runtimeName\)/);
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
 assert.match(runtimePage,/providerRuntimeView/);
 assert.match(runtimePage,/view\.attachable/);
 assert.match(runtimePage,/verifyMachineRuntime/);
 assert.match(runtimePage,/shouldAutoProbe/);
 assert.match(runtimePage,/selectRuntimeMachine/);
 assert.doesNotMatch(runtimePage,/last_seen_at \|\| 0|600/);
 assert.doesNotMatch(host,/createSession|execos|samsmac|tinst_sams_imac/);
});

test('aggregate status describes the connection Check connection probes, not the first duplicate row',()=>{
 const stale={connectionId:'conn_stale',name:'Sam iMac',runtimeAdapter:'agentsamd',transport:'direct_https',endpointUrl:'https://stale.example',executionLane:'local',isDefault:true,isActive:true,priority:1,health:'unreachable',healthCheckedAt:now-30,activeCredentials:1,credentialLastUsed:null,tunnel:null};
 const live={...stale,connectionId:'conn_live',endpointUrl:'https://live.example',isDefault:false,priority:2,health:'healthy',healthCheckedAt:now-30};
 const dup={instanceId:'tinst_dup',name:'Sam iMac',status:'ready',hostname:null,platform:'darwin',arch:'arm64',substrate:'host',lastSeenAt:now,connections:[stale,live],...stale};
 // Both are checkable; the verified connection wins over the stale default,
 // and aggregate follows it rather than a non-checkable first row.
 const localOnly={...stale,connectionId:'conn_local_only',endpointUrl:null,health:'unknown',healthCheckedAt:null};
 const mixed={...dup,connections:[localOnly,live],...localOnly};
 assert.equal(settingsMachineCheckedConnection(mixed).connectionId,'conn_live');
 assert.equal(settingsMachineAggregateStatus(mixed,now),'Verified online');
 assert.equal(settingsMachineCheckedConnection(dup).connectionId,'conn_live');
 // Server device rollup wins even when the checked connection differs.
 assert.equal(settingsMachineAggregateStatus({...dup,deviceStatus:{code:'paired_local_only',label:'Paired · local only'}},now),'Paired · local only');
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

test('same-device merge is an explicit confirmed action wired through the host',async()=>{
 const source=await readFile(new URL('../src/frontend/machines.tsx',import.meta.url),'utf8');
 const host=await readFile(new URL('../../../apps/local-studio/frontend/src/components/runtime/MachinesPanel.tsx',import.meta.url),'utf8');
 const client=await readFile(new URL('../../../apps/local-studio/frontend/src/lib/machines/client.ts',import.meta.url),'utf8');
 assert.match(source,/Same device as another record\?/);
 assert.match(source,/Confirm merge/);
 assert.match(source,/Nothing is merged automatically/);
 assert.match(source,/possible duplicate/);
 assert.match(source,/not proof of the same physical computer/);
 assert.match(source,/useState\(''\)/);
 assert.match(host,/merge: mergeMachines/);
 assert.match(client,/\/api\/machines\/merge/);
});

test('enrollment completion requires the exact account device, connection and redeemed code ID', () => {
 const enrollment={accountId:'au_test',instanceId:'tinst_target',connectionId:'conn_target',enrollmentId:'tenr_NEW',code:'agsm-ABCD-EFGH-JKLM',expiresAt:now+900};
 const connection={...paired,connectionId:'conn_target',activeEnrollmentId:'tenr_OLD',credentialLastUsed:now};
 const target={...machine,instanceId:'tinst_target',name:'Same name',lastSeenAt:now,connections:[connection]};
 assert.equal(settingsMachineEnrollmentMatch([target],enrollment),null,'existing active credential and heartbeat is not proof');
 assert.equal(settingsMachineEnrollmentMatch([{...target,instanceId:'tinst_other',connections:[{...connection,activeEnrollmentId:'tenr_NEW'}]}],enrollment),null,'same name is not proof');
 assert.equal(settingsMachineEnrollmentMatch([{...target,connections:[{...connection,connectionId:'conn_other',activeEnrollmentId:'tenr_NEW'}]}],enrollment),null,'different runtime is not proof');
 assert.equal(settingsMachineEnrollmentMatch([{...target,connections:[{...connection,activeCredentials:0,activeEnrollmentId:'tenr_NEW'}]}],enrollment),null,'revoked pairing is not proof');
 const confirmed={...target,connections:[{...connection,activeEnrollmentId:'tenr_NEW'}]};
 assert.equal(settingsMachineEnrollmentMatch([confirmed],enrollment)?.c.connectionId,'conn_target');
 assert.equal(settingsMachineStatus(target,confirmed.connections[0],now),'Paired · local only','redemption is not remote readiness');
});
test('host command validates and carries the authorized account and exact runtime target', async () => {
 const { machineEnrollmentCommand, machineReconnectCommand }=await import('../../../apps/local-studio/frontend/src/lib/machines/client.ts');
 const enrollment={accountId:'au_test',instanceId:'tinst_target',connectionId:'conn_target',enrollmentId:'tenr_NEW',code:'agsm-ABCD-EFGH-JKLM',expiresAt:now+900};
 assert.equal(machineEnrollmentCommand('https://host.example.test',enrollment,'native-runtime'),
   'npx @inneranimalmedia/agentsam-rc@latest remote --server "https://host.example.test" --account au_test --instance-id tinst_target --connection conn_target --pair-code agsm-ABCD-EFGH-JKLM --runtime-name native-runtime');
 assert.throws(()=>machineEnrollmentCommand('https://host.example.test', {...enrollment,accountId:'au_test;echo bad'}),/Invalid device target/);
 assert.throws(()=>machineEnrollmentCommand('https://host.example.test', {...enrollment,connectionId:'conn_foo;bad'}),/Invalid device target/);
 assert.throws(()=>machineEnrollmentCommand('https://host.example.test', {...enrollment,code:'agsm-fake'}),/Invalid device enrollment response/);
 assert.throws(()=>machineEnrollmentCommand('https://host.example.test/path', enrollment),/Invalid device target/);
 const reconnect=machineReconnectCommand('https://host.example.test',enrollment,'native-runtime');
 assert.equal(reconnect,'npx @inneranimalmedia/agentsam-rc@latest remote --server "https://host.example.test" --account au_test --instance-id tinst_target --connection conn_target --runtime-name native-runtime');
 assert.doesNotMatch(reconnect,/--pair-code/);
});
