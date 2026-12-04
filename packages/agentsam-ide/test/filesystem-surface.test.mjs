import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import fs from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentSamFilesystem } from '../dist/surface/index.js';

test('Disconnected remote source stays an explicit connection state instead of mounting a fake workspace',()=>{
  const html=renderToStaticMarkup(React.createElement(AgentSamFilesystem,{
    sourceId:'github',
    sources:[{
      id:'github',label:'GitHub',state:'disconnected',
      detail:'A GitHub account is not connected',
      connect:()=>{},
    }],
    onSourceSelect:()=>{},
  }));
  assert.match(html,/asi-source-connection-panel/);
  assert.match(html,/A GitHub account is not connected/);
  assert.match(html,/Connect GitHub/);
  assert.equal((html.match(/Connect GitHub/g)||[]).length,1);
  assert.doesNotMatch(html,/New file|Open a file or start building|role="tree"|Commands/);
  assert.doesNotMatch(html,/window\.prompt/);
});

test('Existing untitled document is visible when the editor is remounted',()=>{
  const html=renderToStaticMarkup(React.createElement(AgentSamFilesystem,{
    sourceId:'local',
    sources:[{
      id:'local',label:'Local',state:'connected',workspaceId:'example',
      workspace:{
        list:async()=>[],read:async()=>{throw Error('unneeded')},
        write:async()=>({ok:false,code:'error',message:'unneeded'}),
        create:async()=>{throw Error('unneeded')},
        rename:async()=>{throw Error('unneeded')},
        delete:async()=>{},search:async()=>[],history:async()=>[],restore:async()=>{throw Error('unneeded')},
        configuration:{manualSave:true},
        changes:async()=>[],
      },
    }],
    onSourceSelect:()=>{},
    setup:React.createElement("select",{ "aria-label":"Choose account" }),
  }));
  assert.match(html,/New file/);
  assert.match(html,/Open file/);
  assert.match(html,/Change source location/);
  assert.match(html,/Loading files/);
  assert.match(html,/role="tree"/);
  assert.match(html,/asi-mobile-files-head/);
  assert.match(html,/Modified/);
  assert.match(html,/All Files/);
  assert.match(html,/Search files/);
  assert.match(html,/Show changes/);
});


test('Changes surface opens provider-backed Monaco diffs instead of a file-only list',()=>{
  const component=fs.readFileSync(new URL('../src/surface/WorkspaceEditor.tsx',import.meta.url),'utf8');
  const editor=fs.readFileSync(new URL('../src/monaco/editor.tsx',import.meta.url),'utf8');
  const styles=fs.readFileSync(new URL('../src/surface/workspace-editor.css',import.meta.url),'utf8');
  assert.match(component,/workspace\.gitStatus\?await workspace\.gitStatus\(\)/);
  assert.match(component,/workspace\.gitDiff\(path\)/);
  assert.match(component,/<AgentSamMonacoDiffEditor/);
  assert.match(component,/setPanel\('Changes'\);setExplorerOpen\(true\)/);
  assert.match(component,/gitEntry&&workspace\.gitDiff\?void openDiff/);
  assert.match(component,/original=\{selectedDiff\.originalText\}/);
  assert.match(component,/modified=\{selectedDiff\.modifiedText\}/);
  assert.match(editor,/DiffEditor/);
  assert.match(styles,/\.asi-git-diff-editor/);
  assert.match(styles,/\.asi-git-change-list/);
});
