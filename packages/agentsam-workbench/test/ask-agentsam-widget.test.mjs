import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {BuiltinWidget,BUILTIN_WIDGET_DEFINITIONS,ASK_AGENTSAM_ACTIONS} from '../dist/widgets/index.js';

test('ask-agentsam is a registered ready launcher with a compiled renderer',()=>{
  const def=BUILTIN_WIDGET_DEFINITIONS.find(d=>d.id==='ask-agentsam');
  assert.ok(def); assert.equal(def.componentKey,'AskAgentSamWidget'); assert.equal(def.availability,'ready'); assert.equal(def.kind,'launcher');
});
test('without a host the widget renders passive visuals, never dead buttons',()=>{
  const html=renderToStaticMarkup(createElement(BuiltinWidget,{widgetId:'ask-agentsam'}));
  assert.ok(html.includes('Ask AgentSam')); assert.ok(!html.includes('<button'));
});
test('with a host every action is a real button and the mark is masked from the host URL',()=>{
  const html=renderToStaticMarkup(createElement(BuiltinWidget,{widgetId:'ask-agentsam',askHost:{launch(){},markSrc:'/brand/agentsam-mark.svg'}}));
  assert.equal((html.match(/<button/g)||[]).length,1+ASK_AGENTSAM_ACTIONS.length);
  assert.ok(html.includes('--agentsam-ask-mark:url(&quot;/brand/agentsam-mark.svg&quot;)'));
  for(const a of ASK_AGENTSAM_ACTIONS) assert.ok(html.includes(`aria-label="${a.label}"`));
});
