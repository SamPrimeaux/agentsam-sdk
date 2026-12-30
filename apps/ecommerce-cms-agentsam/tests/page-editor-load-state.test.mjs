import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
const source = readFileSync(new URL('../frontend/static/js/page-editor-review.js', import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
test('existing CMS page is not editable, savable or publishable until canonical page and draft load', async () => {
  const dom = new JSDOM('<body></body>', { url: 'https://example.test/admin/page-edit?slug=about&site_id=site-one', runScripts: 'outside-only' });
  const w = dom.window, d=w.document;
  let rejectFirst, failing = true;
  const mutations = [];
  w.renderShell = (_path, html) => { d.body.innerHTML = html; };
  w.cmsPublicPageUrl = () => null;
  w.cmsAdminFetch = async (url, options) => {
    if (options?.method) { mutations.push([url,options.method]); throw Error('Unexpected mutation'); }
    if (url.endsWith('/about') && failing) return new Promise((_resolve,reject) => { rejectFirst = reject; });
    if (url.endsWith('/about')) return { page:{id:'page-one',slug:'about',title:'About',status:'published',route_path:'/pages/about',sections:[{status:'visible'}]}, site:{id:'site-one'} };
    if (url.endsWith('/content-draft')) return { draft:{ title:'My saved draft', body_html:'<p>Original</p>' } };
    return {pages:[], site:{id:'site-one'}};
  };
  const $ = id => d.getElementById(id);
  const keyboardSave = () => d.dispatchEvent(new w.KeyboardEvent('keydown',{key:'s',metaKey:true,bubbles:true,cancelable:true}));
  try {
    w.eval(source);
    assert.equal($('pe-publish').disabled,true);
    assert.equal($('pe-duplicate').disabled,true);
    assert.equal(d.querySelector('.pe-columns').hidden,true);
    assert.equal($('pe-body').getAttribute('contenteditable'),'false');
    keyboardSave(); $('pe-publish').click();
    await tick(); assert.equal(mutations.length,0);
    rejectFirst(new Error('Page temporarily unavailable')); await tick();
    assert.match($('pe-load-message').textContent,/temporarily unavailable/);
    assert.equal($('pe-load-retry').hidden,false);
    keyboardSave(); await tick(); assert.equal(mutations.length,0);
    failing=false; $('pe-load-retry').click(); await tick();
    assert.equal($('pe-load-status').hidden,true);
    assert.equal(d.querySelector('.pe-columns').hidden,false);
    assert.equal($('pe-publish').disabled,false);
    assert.equal($('pe-title').value,'My saved draft');
    assert.equal($('pe-body').innerHTML,'<p>Original</p>');
    assert.equal(mutations.length,0);
  } finally {w.close();}
});
