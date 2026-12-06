import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

test('imports user-supplied theme token values as editable colorways without a fixed starter', async () => {
  const result = await build({ entryPoints:[new URL('../src/system-token-import.ts',import.meta.url).pathname], bundle:true,platform:'node',format:'esm',write:false });
  const {systemFromTokens}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
  const input={color:{themes:[{id:'day',name:'Day'},{id:'night',name:'Night'}],tokens:[
    {name:'bg-canvas',value:{day:'#ffffff',night:'#101010'}},
    {name:'text-primary',value:{day:'#111111',night:'#eeeeee'}}
  ]},spacing:{tokens:[{name:'space-1',value:'4px'}]}};
  const model=systemFromTokens(input);
  assert.deepEqual(model.colorways,input.color.themes);
  assert.deepEqual(model.colors[0].modes,input.color.tokens[0].value);
  assert.equal(model.colors[0].value,'#ffffff');
  assert.equal(model.colors[1].group,'Text');
  assert.equal(model.spacing[0].value,4);
  assert.notEqual(model.colors[0].id,model.colors[1].id);
  assert.equal(model.components,undefined);
});
