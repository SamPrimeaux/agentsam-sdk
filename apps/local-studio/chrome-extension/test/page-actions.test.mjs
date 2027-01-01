import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { isBrowserActionRequest, isBrowserNavigationUrl } from '../../../../packages/agentsam-browser-surface/src/actions.ts';
import { executePageAction } from '../src/page-actions.ts';
import { readPageSelection } from '../src/selection.ts';

function fixture(html) {
  const { window } = new JSDOM(html, { url: 'https://example.test/page?secret=token' });
  for (const key of ['document','location','Element','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLSelectElement','NodeFilter','Event','getComputedStyle']) {
    Object.defineProperty(globalThis,key,{ value: window[key], configurable:true });
  }
  Object.defineProperty(globalThis,'window',{value:window,configurable:true});
  window.Element.prototype.getClientRects = () => [ {} ];
  return window;
}
test('packaged command validation rejects scripts, malformed URLs and missing tab IDs', () => {
  const request = {requestId:'r1',sessionId:'s1',tabId:'1',action:{kind:'read'}};
  assert.equal(isBrowserActionRequest(request),true);
  assert.equal(isBrowserActionRequest({...request,action:{kind:'evaluate_script',code:'alert(1)'}}),false);
  assert.equal(isBrowserActionRequest({...request,tabId:undefined}),false);
  for (const destination of ['javascript:alert(1)','file:///etc/passwd','https://user:pass@example.test/','https://example.test\\evil']) assert.equal(isBrowserNavigationUrl(destination),false);
});
test('read comes from ordinary page text and strips URL query; rejects changed origin and forms', () => {
  fixture('<body><p>Public text</p><form><label>Private payment text <input autocomplete="cc-number" value="4111111111111111"></label></form><div contenteditable>private draft</div><div hidden>hidden data</div></body>');
  const data = executePageAction({kind:'read'}, 'https://example.test');
  assert.match(data.text,/Public text/);
  assert.doesNotMatch(data.text,/4111111111111111|Private payment text|private draft|hidden data/);
  assert.equal(data.url,'https://example.test/page');
  assert.throws(() => executePageAction({kind:'read'},'https://other.test'),/origin_not_granted/);
  assert.throws(() => executePageAction({kind:'read',selector:'input'},'https://example.test'),/sensitive_field/);
});
test('type and select only through packaged DOM operations, not protected inputs', () => {
  fixture('<body><input id="search"><input id="pw" type="password"><select><option value="a">A</option><option value="b">B</option></select><form><input id="card" autocomplete="cc-number"><button>Pay</button></form></body>');
  const origin = 'https://example.test';
  assert.equal(executePageAction({kind:'type',selector:'#search',value:'hello'},origin).performed,true);
  assert.equal(document.querySelector('#search').value,'hello');
  assert.equal(executePageAction({kind:'select',selector:'select',value:'b'},origin).performed,true);
  assert.equal(document.querySelector('select').value,'b');
  assert.throws(() => executePageAction({kind:'type',selector:'#pw',value:'secret'},origin),/sensitive_field/);
  assert.throws(() => executePageAction({kind:'click',selector:'button'},origin),/sensitive_field/);
});
test('explicit handoff excludes form selection and cross-origin replacement', () => {
  const w = fixture('<body><p>Public text</p><form>Private data</form></body>');
  const range = document.createRange();
  range.selectNodeContents(document.querySelector('p'));
  const sel = w.getSelection();
  sel.removeAllRanges(); sel.addRange(range);
  assert.equal(readPageSelection('https://example.test'),'Public text');
  range.selectNodeContents(document.querySelector('form'));
  sel.removeAllRanges(); sel.addRange(range);
  assert.equal(readPageSelection('https://example.test'),'');
  assert.throws(() => readPageSelection('https://wrong.test'),/origin_not_granted/);
});
