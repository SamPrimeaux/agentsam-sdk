import test from 'node:test';
import assert from 'node:assert/strict';
import {handleStudioWidgetData} from './studio-widget-data.js';
const request=(zone='America/Chicago')=>new Request('https://example.test/api/widgets/data?key=daily-scripture&timeZone='+encodeURIComponent(zone));
const now=new Date('2026-12-15T06:27:00Z');
const envFor=(installed)=>({DB:{prepare(sql){assert.match(sql,/i.account_id=\?/);return {bind(account,key){assert.equal(account,'account-a');assert.equal(key,'daily-scripture');return {first:async()=>installed?{preferences_json:'{}'}:null};}};}}});
test('authenticated installed account can load daily scripture without provider credentials',async()=>{
  const response=await handleStudioWidgetData(request(),envFor(true),'account-a','user-a',{now});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  const body=await response.json();
  assert.equal(body.ok,true);
  assert.equal(body.data.reference,'Ephesians 4:29');
});
test('reject anonymous, uninstalled and invalid timezone requests',async()=>{
  assert.equal((await handleStudioWidgetData(request(),envFor(true),null,'user-a',{now})).status,401);
  assert.equal((await handleStudioWidgetData(request(),envFor(false),'account-a','user-a',{now})).status,404);
  assert.equal((await handleStudioWidgetData(request('invalid'),envFor(true),'account-a','user-a',{now})).status,400);
});
