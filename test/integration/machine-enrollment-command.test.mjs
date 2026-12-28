import assert from 'node:assert/strict';
import test from 'node:test';
const now = 10000;
test('host command validates and carries the authorized account and exact runtime target', async () => {
 const { machineEnrollmentCommand, machineReconnectCommand }=await import('../../apps/local-studio/frontend/src/lib/machines/client.ts');
 const enrollment={accountId:'au_test',instanceId:'tinst_target',connectionId:'conn_target',enrollmentId:'tenr_NEW',code:'agsm-ABCD-EFGH-JKLM',expiresAt:now+900};
 assert.equal(machineEnrollmentCommand('https://host.example.test',enrollment,'native-runtime'),
   'npx --package @inneranimalmedia/agentsam-sdk@latest agentsam remote --server "https://host.example.test" --account au_test --instance-id tinst_target --connection conn_target --pair-code agsm-ABCD-EFGH-JKLM --runtime-name native-runtime');
 assert.throws(()=>machineEnrollmentCommand('https://host.example.test', {...enrollment,accountId:'au_test;echo bad'}),/Invalid device target/);
 assert.throws(()=>machineEnrollmentCommand('https://host.example.test', {...enrollment,connectionId:'conn_foo;bad'}),/Invalid device target/);
 assert.throws(()=>machineEnrollmentCommand('https://host.example.test', {...enrollment,code:'agsm-fake'}),/Invalid device enrollment response/);
 assert.throws(()=>machineEnrollmentCommand('https://host.example.test/path', enrollment),/Invalid device target/);
 const reconnect=machineReconnectCommand('https://host.example.test',enrollment,'native-runtime');
 assert.equal(reconnect,'npx --package @inneranimalmedia/agentsam-sdk@latest agentsam remote --server "https://host.example.test" --account au_test --instance-id tinst_target --connection conn_target --runtime-name native-runtime');
 assert.doesNotMatch(reconnect,/--pair-code/);
});
