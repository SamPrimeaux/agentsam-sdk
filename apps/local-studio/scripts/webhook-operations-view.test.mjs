import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LatestOperationsRead,
  deliveryStatusLabel,
  groupDeliveryHistory,
  operationErrorMessage,
  readTestDeliveryReceipt,
  requireOperationsArray,
} from '../frontend/src/components/operations/webhook-operations-view.ts';

test('test acceptance is a queue receipt, not a successful HTTP delivery', () => {
  assert.deepEqual(readTestDeliveryReceipt({ok:true,delivery:{id:'whd_1',status:'queued',idempotencyKey:'not-rendered'}}),{id:'whd_1',status:'queued'});
  assert.deepEqual(readTestDeliveryReceipt({ok:true,delivery:{id:'whd_1',status:'existing'}}),{id:'whd_1',status:'existing'});
  assert.throws(() => readTestDeliveryReceipt({ok:true}), /did not contain a delivery receipt/);
  assert.throws(() => readTestDeliveryReceipt({delivery:{id:'whd_1',status:'delivered'}}), /did not contain a delivery receipt/);
});

test('delivery status is independent of latest individual attempt', () => {
  const rows = [
    {id:'whd_1',status:'queued',attempt_count:2,attempt_id:'a2',attempt_number:2,attempt_status:'failed',attempt_response_status:503},
    {id:'whd_1',status:'queued',attempt_count:2,attempt_id:'a1',attempt_number:1,attempt_status:'failed',attempt_response_status:429},
    {id:'whd_2',status:'delivered',attempt_count:1,attempt_id:'b1',attempt_number:1,attempt_status:'succeeded',attempt_response_status:202},
    {id:'whd_3',status:'queued',attempt_count:0,attempt_id:null,attempt_number:null},
    {id:'whd_4',status:'unknown',attempt_count:1,attempt_id:'d1',attempt_number:1,attempt_status:'unknown'},
  ];
  const groups = groupDeliveryHistory(rows);
  assert.deepEqual(groups.map(group => deliveryStatusLabel(group.delivery.status, group.delivery.attempt_count)),
    ['Retry scheduled','Delivered','Queued','Outcome unknown']);
  assert.deepEqual(groups[0].attempts.map(attempt=>attempt.attempt_number), [2,1]);
  assert.equal(groups[2].attempts.length, 0);
  assert.equal(deliveryStatusLabel('failed',5),'Failed');
});

test('new reads supersede prior selections and late transport responses cannot change the current view', async () => {
  const latest = new LatestOperationsRead();
  let resolveOld, oldSignal;
  const values = [];
  const old = latest.run(signal => {
    oldSignal=signal;
    return new Promise(resolve => { resolveOld=resolve; });
  }, {success:value => values.push(value),failure:error=>values.push(error.message),finished:()=>values.push('old finished')});
  await Promise.resolve();
  await latest.run(async () => 'new history', {success:value => values.push(value),failure:error=>values.push(error.message),finished:()=>values.push('new finished')});
  resolveOld('obsolete history');
  await old;
  await Promise.resolve();
  assert.equal(oldSignal.aborted,true);
  assert.deepEqual(values,['new history','new finished']);
});

test('unresponsive reads time out and cleanup aborts without publishing stale errors', async () => {
  const latest = new LatestOperationsRead();
  let signal;
  const values=[];
  await latest.run(current => { signal=current; return new Promise(()=>{}); },
    {success:value=>values.push(value),failure:error=>values.push(error.message),finished:()=>values.push('finished')},5);
  assert.equal(signal.aborted,true);
  assert.match(values[0],/timed out/);
  assert.equal(values[1],'finished');
  const cancelled=latest.run(async()=>new Promise(()=>{}),{success:()=>values.push('unexpected'),failure:()=>values.push('unexpected'),finished:()=>values.push('unexpected')});
  latest.cancel();
  await cancelled;
  assert.equal(values.length,2);
});

test('errors distinguish access, provider failure and unknown response from empty lists', () => {
  assert.match(operationErrorMessage(401),/session/);
  assert.match(operationErrorMessage(403,'account_admin_required'),/owners and admins/);
  assert.match(operationErrorMessage(503,'webhook_queue_enqueue_failed'),/could not be queued/);
  assert.match(operationErrorMessage(500),/Try refreshing/);
  assert.throws(()=>requireOperationsArray({ok:true},'deliveries'),/unexpected response/);
  assert.deepEqual(requireOperationsArray({ok:true,deliveries:[]},'deliveries'),[]);
});
