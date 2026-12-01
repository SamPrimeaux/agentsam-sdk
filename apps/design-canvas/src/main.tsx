import { createRoot } from 'react-dom/client';
import { DesignCanvasApp } from './DesignCanvasApp';
const mount=document.getElementById('app');
if(!mount) throw new Error('Design Canvas mount missing');
const local = ['localhost','127.0.0.1','::1'].includes(location.hostname);
const view = new URLSearchParams(location.search).get('view');
const artifactId = location.hash.match(/^#\/design\/([^/?]+)/)?.[1];
createRoot(mount).render(<DesignCanvasApp initialActiveId={artifactId} initialRoute={view === 'workflows' || view === 'automations' ? view : undefined} initialReferenceBoardId={new URLSearchParams(location.search).get('artboard') || undefined} onOpenWorkflowChat={local && location.port!=='4178' ? (title,comment) => {
  const nonce=crypto.randomUUID();
  const target=new URL('/admin/agentsam',location.origin);
  target.searchParams.set('workflowChat',nonce);
  sessionStorage.setItem('agentsam:workflow-chat:'+nonce,JSON.stringify({title,comment}));
  location.assign(target.href);
} : undefined}/>);
