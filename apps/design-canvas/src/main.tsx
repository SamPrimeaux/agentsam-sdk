import { createRoot } from 'react-dom/client';
import { DesignCanvasApp } from './DesignCanvasApp';
const mount=document.getElementById('app');
if(!mount) throw new Error('Design Canvas mount missing');
const local = ['localhost','127.0.0.1','::1'].includes(location.hostname);
const view = new URLSearchParams(location.search).get('view');
const artifactId = location.hash.match(/^#\/design\/([^/?]+)/)?.[1];
createRoot(mount).render(<DesignCanvasApp initialActiveId={artifactId} initialRoute={view === 'workflows' || view === 'automations' ? view : undefined} initialReferenceBoardId={new URLSearchParams(location.search).get('artboard') || undefined} onOpenWorkflowChat={local && location.port!=='4178' ? (title,comment,intent) => {
  const nonce=crypto.randomUUID();
  const target=new URL('/admin/agentsam',location.origin);
  target.searchParams.set('workflowChat',nonce);
  sessionStorage.setItem('agentsam:workflow-chat:'+nonce,JSON.stringify({title,comment,intent}));
  location.assign(target.href);
} : undefined} onOpenCode={local ? (context) => {
  const target = new URL('/admin/agentsam', location.port === '4178' ? 'http://localhost:8081' : location.origin);
  target.searchParams.set('openApp','code');
  const nonce=crypto.randomUUID();
  target.searchParams.set('handoff',nonce);
  if(context?.codeFiles?.length&&target.origin===location.origin){
    try{sessionStorage.setItem('agentsam:template-handoff:'+nonce,JSON.stringify(context.codeFiles));}catch{throw Error('Unable to preserve template files in this browser tab');}
  }
  if(context?.artifactId) target.searchParams.set('artifactId',context.artifactId);
  if(context?.title) target.searchParams.set('artifactTitle',context.title);
  if(context?.artifactType) target.searchParams.set('artifactType',context.artifactType);
  location.assign(target.href);
} : undefined}/>);
