const fs=require('node:fs'), vm=require('node:vm'), assert=require('node:assert/strict'), path=require('node:path');
const root=path.join(__dirname,'..');
const source=fs.readFileSync(path.join(root,'portal.js'),'utf8');
const stub=()=>({hidden:true,innerHTML:'',setAttribute(){},removeAttribute(){},querySelectorAll(){return[];},focus(){},addEventListener(){}});
const nodes=new Map();
const document={querySelector(s){if(s==='#main h1')return{textContent:'Test'};if(s==='#otp')return null;if(!nodes.has(s))nodes.set(s,stub());return nodes.get(s)},addEventListener(){}};
const script=new vm.Script(source+'\n;globalThis.result={pages,names,otp};');
const context={document,window:{addEventListener(){}},location:{hash:'#signin',protocol:'file:',hostname:''},navigator:{},clearInterval(){},setInterval(){},console};
vm.createContext(context);script.runInContext(context);
const {pages,names}=context.result;
assert.equal(Object.keys(pages).length,23);
for(const [name,make] of Object.entries(pages)){
 const html=make();assert.match(html,/<h1>[^<]+<\/h1>/,name);
 for(const match of html.matchAll(/href="#([^"]+)"/g))assert.ok(Object.hasOwn(pages,match[1]),name+' links to '+match[1]);
 for(const match of html.matchAll(/src="(assets\/[^"]+)"/g))assert.ok(fs.existsSync(path.join(root,match[1])),match[1]);
}
for(const list of Object.values(names))for(const [route] of list)assert.ok(Object.hasOwn(pages,route));
assert.match(pages.pin(),/maxlength="8"/);assert.match(pages.verify(),/maxlength="6"/);
const manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.webmanifest')));
assert.equal(manifest.display,'standalone');for(const icon of manifest.icons)assert.ok(fs.existsSync(path.join(root,icon.src)));
for(const match of fs.readFileSync(path.join(root,'sw.js'),'utf8').matchAll(/'(assets\/[^']+)'/g))assert.ok(fs.existsSync(path.join(root,match[1])));
console.log('PASS: 23 screen templates, internal links, verification lengths, manifest and service worker assets.');
