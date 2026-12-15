import {useEffect,useRef,useState} from 'react';
import type {AgentSamWidgetDataHost} from '@inneranimalmedia/agentsam-contracts/widgets';

type Reading = {date:string;reference:string;text:string;translation:string;sourceUrl:string;artwork:{sceneKey:string;seed:number;animated:boolean}};
function isReading(value:unknown):value is Reading {
  if(!value || typeof value!=='object')return false;
  const r=value as Partial<Reading>;
  return typeof r.date==='string' && typeof r.reference==='string' && typeof r.text==='string' && typeof r.translation==='string' && typeof r.sourceUrl==='string' && r.sourceUrl.startsWith('https://ebible.org/eng-web/') && r.artwork?.sceneKey==='celestial-forest' && Number.isSafeInteger(r.artwork.seed);
}
export function CelestialForest({seed,animated=true}:{seed:number;animated?:boolean}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const [visible,setVisible]=useState(false);
  useEffect(()=>{
    const el=canvas.current;if(!el)return;
    const ctx=el.getContext('2d');if(!ctx)return;
    let state=(seed>>>0)||1;
    const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296;};
    const w=900,h=1400;el.width=w;el.height=h;
    const sky=ctx.createLinearGradient(0,0,w*.65,h);sky.addColorStop(0,'#091c27');sky.addColorStop(.55,'#214b5b');sky.addColorStop(1,'#7297a2');ctx.fillStyle=sky;ctx.fillRect(0,0,w,h);
    for(let i=0;i<1050;i++){
      const y=random()*h,x=w*(.40+.20*y/h)+(random()-.5)*w*.65,r=20+random()*115;
      const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba(171,209,215,.022)');g.addColorStop(1,'rgba(171,209,215,0)');ctx.fillStyle=g;ctx.fillRect(x-r,y-r,r*2,r*2);
    }
    for(let i=0;i<10500;i++){
      const x=random()*w,y=random()*h;
      const band=Math.exp(-Math.pow((x-w*(.40+.20*y/h))/(w*.19),2));
      if(random()>.28+.72*band)continue;
      const r=.2+Math.pow(random(),7)*2.1;
      ctx.fillStyle='rgba(226,242,244,'+(.10+random()*.67)+')';ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();
    }
    for(let layer=0;layer<2;layer++){
      ctx.fillStyle=layer===0?'#102832':'#07151b';
      const base=h*(layer===0?.87:.94);
      ctx.beginPath();ctx.moveTo(0,h);
      for(let x=0;x<=w;x+=4)ctx.lineTo(x,base-x*.12+Math.sin(x*.012)*22);
      ctx.lineTo(w,h);ctx.fill();
      for(let x=-10;x<w+20;x+=8+random()*14){
        const y=base-x*.12+Math.sin(x*.012)*22+8;
        const height=28+random()*105,half=height*(.12+random()*.09);
        ctx.fillRect(x-1.5,y-height,3,height);
        for(let j=0;j<7;j++){
          const t=j/7,yy=y-height+height*t,ww=half*(.15+t);
          ctx.beginPath();ctx.moveTo(x,yy-12);ctx.lineTo(x-ww,yy+height*.24);ctx.lineTo(x+ww,yy+height*.24);ctx.closePath();ctx.fill();
        }
      }
    }
    if(typeof IntersectionObserver==='undefined'){setVisible(true);return;}
    const observer=new IntersectionObserver(([entry])=>setVisible(entry.isIntersecting));observer.observe(el);return()=>observer.disconnect();
  },[seed]);
  return <canvas aria-hidden="true" ref={canvas} className={'as-scripture-sky'+(animated&&visible?' as-scripture-motion':'')}/>;
}
const styles=`
.as-scripture-card{isolation:isolate;position:relative;overflow:hidden;display:flex;flex-direction:column;justify-content:space-between;box-sizing:border-box;background:#173746;color:white;border-radius:18px;min-height:240px;height:100%;padding:22px;text-align:left;container-type:inline-size}
.as-scripture-sky{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:-2;transform:scale(1.055)}
.as-scripture-motion{animation:as-scripture-drift 32s ease-in-out infinite alternate}
.as-scripture-card:after{content:'';position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,10,18,.48),rgba(0,12,20,.30) 62%,rgba(0,7,12,.68));z-index:-1;pointer-events:none}
.as-scripture-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;font:500 12px/1.5 system-ui,sans-serif}
.as-scripture-head strong{display:block;font-size:14px;font-weight:650}
.as-scripture-copy{font:400 clamp(16px,7cqw,36px)/1.24 Georgia,'Times New Roman',serif;letter-spacing:-.018em;margin:18px 0 24px;overflow-wrap:anywhere}
.as-scripture-action{border:1px solid #ffffff40;background:#0b20284d;color:white;border-radius:999px;min-width:36px;min-height:36px;padding:6px 10px;cursor:pointer;font:500 12px system-ui}
.as-scripture-footer{display:flex;justify-content:space-between;align-items:center;gap:8px;font:11px system-ui}
.as-scripture-footer a{color:white;text-decoration:underline;text-underline-offset:3px}
.as-scripture-dialog{position:fixed;inset:0;margin:auto;border:0;padding:0;width:min(100%,620px);height:min(100%,900px);max-width:100%;max-height:100%;background:#173746;color:white;border-radius:20px}
.as-scripture-dialog::backdrop{background:rgba(0,0,0,.78)}
.as-scripture-dialog .as-scripture-card{height:100%;min-height:0;padding:clamp(22px,6vw,52px);padding-top:max(32px,env(safe-area-inset-top));border-radius:0;overflow:auto}
.as-scripture-dialog .as-scripture-copy{font-size:clamp(27px,8cqw,49px);line-height:1.27}
.as-scripture-dialog .as-scripture-head{font-size:15px}.as-scripture-dialog .as-scripture-head strong{font-size:19px}
@keyframes as-scripture-drift{from{transform:scale(1.055) translate(-.6%,0)}to{transform:scale(1.12) translate(.7%,-.5%)}}
@media(prefers-reduced-motion:reduce){.as-scripture-motion{animation:none}}
@media(max-width:600px){.as-scripture-dialog{border-radius:0;width:100%;height:100%}}
`;
export function DailyScriptureWidget({dataHost,interactive=true}:{dataHost?:AgentSamWidgetDataHost;interactive?:boolean}) {
  const [reading,setReading]=useState<Reading|null>(null);
  const [status,setStatus]=useState<'loading'|'ready'|'error'|'stale'>('loading');
  const [attempt,setAttempt]=useState(0);
  const [open,setOpen]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    let active=true;let controller:AbortController|undefined;
    const load=async()=>{controller?.abort();const current=new AbortController();controller=current;
      try{if(!dataHost)throw Error('host unavailable');const data=await dataHost.load('daily-scripture',current.signal);
        if(!isReading(data))throw Error('invalid reading');if(active&&!current.signal.aborted){setReading(data);setStatus('ready');}
      }catch{if(active&&!current.signal.aborted)setStatus(s=>s==='ready'||s==='stale'?'stale':'error');}};
    void load();const timer=setInterval(()=>{if(!document.hidden)void load();},60000);
    const resume=()=>{if(!document.hidden)void load();};document.addEventListener('visibilitychange',resume);
    return()=>{active=false;controller?.abort();clearInterval(timer);document.removeEventListener('visibilitychange',resume);};
  },[dataHost,attempt]);
  useEffect(()=>{const el=dialog.current;if(open&&el&&!el.open)el.showModal();},[open]);
  const card=(full:boolean)=><section className="as-scripture-card" aria-label="Daily Scripture">
    <CelestialForest seed={reading?.artwork.seed??92841} animated={reading?.artwork.animated!==false}/>
    <header className="as-scripture-head"><div>Verse of the Day{reading&&<strong>{reading.reference} {reading.translation}</strong>}</div>
    {interactive&&(full||reading)&&<button type="button" className="as-scripture-action" aria-label={full?'Close reading':'Expand reading'} onClick={()=>full?dialog.current?.close():setOpen(true)}>{full?'Close':'Expand'}</button>}</header>
    {reading?<blockquote className="as-scripture-copy">{reading.text}</blockquote>:<p role="status">{status==='loading'?'Loading daily reading…':'Daily reading unavailable.'}</p>}
    <footer className="as-scripture-footer">{reading?<><time dateTime={reading.date}>{reading.date}</time><a href={reading.sourceUrl} target="_blank" rel="noreferrer">Read chapter</a></>:<span/>}
    {(status==='error'||status==='stale')&&<button type="button" className="as-scripture-action" onClick={()=>setAttempt(x=>x+1)}>{status==='stale'?'Refresh reading':'Retry'}</button>}</footer>
  </section>;
  return <><style>{styles}</style>{card(false)}{open&&<dialog ref={dialog} className="as-scripture-dialog" aria-label="Daily Scripture reading" onClose={()=>setOpen(false)}>{card(true)}</dialog>}</>;
}
