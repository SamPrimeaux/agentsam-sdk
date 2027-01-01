import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {presentApproval} from '../frontend/src/components/workbench/approval-presentation.ts';
test('terminal request presents target, operation and honest missing command',()=>{
 const a=presentApproval({actionSummary:'Run a command on Mac',riskLevel:'high',sanitizedInput:{operation:'terminal.execute',cwd:'/workspace/sdk',lane:'local',runtime_adapter:'agentsamd',command_chars:354,command_sha256:'fake-hash'}});
 assert.equal(a.title,'Run a terminal command');assert.equal(a.riskLabel,'High risk');assert.equal(a.commandUnavailable,true);
 assert.ok(a.primary.some(x=>x.label==='Working directory'&&x.value==='/workspace/sdk'));
 assert.ok(a.extras.some(x=>x.label==='Command fingerprint'&&x.value==='fake-hash'));
 assert.equal(a.status,'pending');
});
test('provider activity labels recorded decisions, not execution success; suppresses credential fields',()=>{
 const a=presentApproval({toolName:'Create GitHub branch',status:'approved',sanitizedInput:{repository:'owner/repo',branch:'fix/ui',api_token:'secret-fixture',payload:{password:'hidden',count:2}}});
 assert.equal(a.statusLabel,'Approved');assert.equal(a.commandUnavailable,false);
 assert.ok(a.primary.some(x=>x.value==='owner/repo'));
 assert.ok(a.extras.some(x=>x.value==='2'));
 assert.doesNotMatch(JSON.stringify(a),/secret-fixture|hidden/);
});
test('explicit sanitized command text is readable, risk is not fabricated',()=>{
 const a=presentApproval({sanitizedInput:{operation:'terminal.execute',command:'git status'}});
 assert.equal(a.command,'git status');assert.equal(a.commandUnavailable,false);assert.equal(a.riskLabel,'Risk not specified');
});
test('shared approval client preserves authenticated exact-row decision and removes raw JSON',()=>{
 const ui=readFileSync(new URL('../frontend/src/components/workbench/code-approval-menu.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(ui,/JSON\.stringify\(item\.sanitizedInput/);
 assert.match(ui,/passkeyForApproval\(id\)/);
 assert.match(ui,/status=all&limit=100/);
 assert.match(ui,/Approve once/);
});


test('companion and Code share independently loaded approval styles and retain decided history',()=>{
 const ui=readFileSync(new URL('../frontend/src/components/workbench/code-approval-menu.tsx',import.meta.url),'utf8');
 const css=readFileSync(new URL('../frontend/src/components/workbench/code-approval-menu.css',import.meta.url),'utf8');
 assert.match(ui,/import "\.\/code-approval-menu\.css"/);
 assert.match(css,/\.code-approval-view \{/);
 assert.match(ui,/const \[history, setHistory\] = useState\(resourceFilter !== "mail"\)/);
 assert.match(ui,/setHistory\(true\);/);
 assert.match(ui,/visibilitychange/);
 assert.match(ui,/clearInterval/);
 assert.match(ui,/Account execution policy/);
});

test('composer chooses execution policy only; Companion owns actionable approvals',()=>{
 const ui=readFileSync(new URL('../frontend/src/components/workbench/code-approval-menu.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(ui,/Session approvals|showActivity|activityVisible/i);
 assert.match(ui,/if \(!inline \|\| decidingId\) return/);
 assert.match(ui,/resourceFilter/);
 assert.match(ui,/loadComposerCatalog/);
 assert.match(ui,/code-approval-request-disclosure/);
 assert.equal(presentApproval({toolKey:'github.push'}).resourceKind,'github');
 assert.equal(presentApproval({toolName:'Send email'}).resourceKind,'mail');
 assert.equal(presentApproval({toolKey:'cloudflare.dns.update'}).resourceKind,'cloudflare');
 assert.equal(presentApproval({toolKey:'stripe.refund'}).resourceKind,'stripe');
});
