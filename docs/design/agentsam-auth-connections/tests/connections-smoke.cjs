const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
const root=path.join(__dirname,'..'),nodes=new Map();
const selector=s=>{if(!nodes.has(s))nodes.set(s,{innerHTML:'',textContent:'',hidden:false,open:false,showModal(){this.open=true;},close(){this.open=false;}});return nodes.get(s)};
const context={document:{querySelector:selector,querySelectorAll:()=>[],addEventListener(){}},globalThis:null,setTimeout(){},clearTimeout(){}};
context.globalThis=context;vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root,'connections.js'),'utf8')+'\n;globalThis.testAPI={tab(t){mode=t;render()},pair(t){pairMethod=t;pair()},join,sshForm};',context);
const api=context.testAPI;
for(const [tab,expected] of [['inbound','Authorized devices'],['outbound','Computers you can access'],['ssh','SSH hosts']]){api.tab(tab);assert.match(selector('#content').innerHTML,new RegExp(expected))}
api.pair('phone');assert.match(selector('#modal-body').innerHTML,/preview-qr.svg/);
api.pair('computer');assert.match(selector('#modal-body').innerHTML,/Copy sample code/);
api.join();assert.match(selector('#modal-body').innerHTML,/join-code/);
api.sshForm();assert.match(selector('#modal-body').innerHTML,/SSH agent/);
for(const f of ['connections.html','connections.css','connections.js','assets/agentsam-mark.svg','assets/preview-qr.svg'])assert.ok(fs.existsSync(path.join(root,f)));
console.log('PASS: desktop tabs, QR/manual pair dialogs, join and SSH templates.');
