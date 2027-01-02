import test from "node:test";
import assert from "node:assert/strict";
import {handleStudioSkills} from "./studio-skills.js";

function stubDb(){
  const rows=[
    {id:"skill_own",account_id:"acct_a",name:"My skill",slash_trigger:"/mine",description:"my saved skill",content_markdown:"my instructions",version:2,is_active:1,access_mode:"read_only",icon:"/api/brand-assets/composer-actions/v1/deep-research-128.webp",updated_at:"now"},
    {id:"skill_other",account_id:"acct_b",name:"Other skill",slash_trigger:"/other",description:"other",content_markdown:"other instructions",version:2,is_active:1,access_mode:"read_only",updated_at:"now"},
  ];
  return {rows,prepare(sql){return {bind(...args){return {
    async all(){return {results:rows.filter(row=>row.account_id===args[0]&&row.is_active).slice(args[2],args[2]+args[1])};},
    async first(){return rows.find(row=>row.account_id===args[0]&&row.id===args[1]&&row.is_active)||null;},
    async run(){
      const id=sql.includes("UPDATE agentsam_skill")&&sql.includes("SET is_active=0")?args[0]:args[5];
      const account=sql.includes("SET is_active=0")?args[1]:args[6];
      const target=rows.find(row=>row.id===id&&row.account_id===account&&row.is_active);
      if(!target)return {meta:{changes:0}};
      if(sql.includes("SET is_active=0"))target.is_active=0;
      else Object.assign(target,{name:args[0],slash_trigger:args[1],description:args[2],content_markdown:args[3]});
      return {meta:{changes:1}};
    },
  }}}}};
}
const call=(db,account,method,path="/api/settings/skills",data)=>handleStudioSkills(
  new Request("https://agentsam.inneranimalmedia.com"+path,{
    method,headers:data?{"content-type":"application/json"}:{},
    ...(data?{body:JSON.stringify(data)}:{}),
  }),{DB:db},account);

test("only account-owned skills appear and are editable regardless of legacy read_only metadata",async()=>{
  const db=stubDb();
  const list=await (await call(db,"acct_a","GET")).json();
  assert.equal(list.skills.length,1);
  assert.equal(list.skills[0].readOnly,false);
  assert.equal(list.skills[0].name,"My skill");
  assert.equal(list.skills[0].icon,"/api/brand-assets/composer-actions/v1/deep-research-128.webp");
  const patch={name:"Edited skill",trigger:"/edited",description:"mine",content:"Long enough instructions"};
  assert.equal((await call(db,"acct_a","PUT","/api/settings/skills/skill_own",patch)).status,200);
  assert.equal(db.rows[0].name,"Edited skill");
  assert.equal((await call(db,"acct_b","DELETE","/api/settings/skills/skill_own")).status,404);
  assert.equal((await call(db,"acct_a","DELETE","/api/settings/skills/skill_own")).status,200);
  assert.equal(db.rows[0].is_active,0);
});

test("composer lists skill metadata in pages and resolves only owned active skill content",async()=>{
  const db=stubDb();
  db.rows.push({...db.rows[0],id:"skill_second",name:"New skill"});
  const list=await (await call(db,"acct_a","GET","/api/settings/skills?limit=1&offset=0&include_content=0")).json();
  assert.equal(list.skills.length,1);
  assert.equal(list.skills[0].content,undefined);
  assert.equal(list.hasMore,true);
  assert.equal(list.nextOffset,1);
  const second=await (await call(db,"acct_a","GET","/api/settings/skills?limit=1&offset=1")).json();
  assert.equal(second.skills[0].id,"skill_second");
  assert.equal(second.hasMore,false);
  assert.equal((await (await call(db,"acct_a","GET","/api/settings/skills/skill_second")).json()).skill.content,"my instructions");
  assert.equal((await call(db,"acct_b","GET","/api/settings/skills/skill_second")).status,404);
});
