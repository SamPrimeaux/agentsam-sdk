import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isBrowserNavigationUrl, isBrowserAction, isBrowserActionRequest, isBrowserActionResult, browserResultMatches, interactionToAction } from '../dist/index.js';
test('action contract is bounded and never accepts code or privileged URLs', () => {
  for (const u of ['javascript:alert(1)','file:///etc/passwd','chrome://settings','https://x:y@host.test','https:\\host.test',' https://host.test']) assert.equal(isBrowserNavigationUrl(u), false);
  assert.equal(isBrowserNavigationUrl('https://host.test/path'), true);
  for (const a of [{kind:'evaluate',script:'alert(1)'},{kind:'click',selector:'#ok',code:'x'},{kind:'type',selector:'x',value:'x'.repeat(17000)},{kind:'scroll',deltaY:Infinity},{kind:'tabs',operation:'close'}]) assert.equal(isBrowserAction(a),false);
  assert.equal(isBrowserAction({kind:'tabs',operation:'create',url:'https://host.test'}),true);
  assert.equal(isBrowserAction({kind:'type',selector:'#query',value:'hello'}),true);
  assert.deepEqual(interactionToAction({kind:'scroll',deltaY:100}),{kind:'scroll',deltaY:100});
  assert.equal(interactionToAction({kind:'submit'}),null);
});
test('each non-tab operation requires an explicit session and tab and result correlation', () => {
  const req={requestId:'r1',sessionId:'s1',tabId:'t1',action:{kind:'read'}};
  assert.equal(isBrowserActionRequest(req),true);
  assert.equal(isBrowserActionRequest({...req,tabId:undefined}),false);
  assert.equal(isBrowserActionRequest({...req,accountId:'untrusted'}),false);
  const result={requestId:'r1',sessionId:'s1',tabId:'t1',ok:true,result:{kind:'page',url:'https://host.test/',text:'Page data'}};
  assert.equal(isBrowserActionResult(result),true);
  assert.equal(browserResultMatches(req,result),true);
  assert.equal(browserResultMatches(req,{...result,sessionId:'s2'}),false);
  assert.equal(browserResultMatches(req,{...result,result:{kind:'interaction',performed:true}}),false);
  assert.equal(isBrowserActionResult({...result,result:{...result.result,script:'x'}}),false);
});
