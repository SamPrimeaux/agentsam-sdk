import { useEffect, useState } from 'react';
import { Download, FileText } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { SideTab } from '@inneranimalmedia/agentsam-local-shared';
import { IconAction } from '@/components/ui/icon-action';
import { useCurrentUserState } from '@/lib/auth/use-current-user';
import { readChatAttachment } from '@/lib/content/chat-images';
import { documentPreviewFormat } from '@/lib/work/document-preview';

type DocumentResource = NonNullable<SideTab['attachedResource']>;

export function ConversationDocumentStage({ tab }: { tab: SideTab }) {
  const { user, isPending } = useCurrentUserState();
  const resource = tab.attachedResource;
  if (isPending) return <p role="status" className="p-4 text-sm">Opening document…</p>;
  if (!resource) return <p role="status" className="p-4 text-sm">Reopen this document from the conversation.</p>;
  if (!user?.id) return <p role="status" className="p-4 text-sm">Sign in to open this document.</p>;
  return <DocumentReader key={JSON.stringify([user.id, resource.blobId, resource.size, resource.mimeType])}
    resource={resource} accountId={user.id} title={tab.title} />;
}

function DocumentReader({ resource, accountId, title }: { resource: DocumentResource; accountId: string; title: string }) {
  const [status, setStatus] = useState<{ blob: Blob; text: string | null } | { error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { blobId, name, mimeType, size, kind } = resource;
  const format = documentPreviewFormat(name, mimeType);
  useEffect(() => {
    let active = true;
    void readChatAttachment({ id: blobId, name, mimeType, size, kind, source: { type: 'blob', blobId }, lifetime: 'conversation' }, accountId)
      .then(async blob => {
        const text = format && blob.size <= 1_000_000 ? await blob.text() : null;
        if (active) setStatus({ blob, text });
      })
      .catch(() => { if (active) setStatus({ error: 'This document couldn’t be opened on this device.' }); });
    return () => { active = false; };
  }, [accountId, attempt, blobId, format, kind, mimeType, name, size]);

  function download() {
    if (!status || !('blob' in status)) return;
    const url = URL.createObjectURL(status.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section className="agentsam-document-stage" aria-label="Document preview">
    <header className="agentsam-document-toolbar">
      <div className="agentsam-document-title"><FileText size={16} aria-hidden="true" /><span title={title}>{title}</span></div>
      <IconAction type="button" variant="ghost" label={'Download ' + name} disabled={!status || !('blob' in status)} onClick={download}><Download size={17} /></IconAction>
    </header>
    <div className="agentsam-document-scroll" tabIndex={0} aria-label="Document contents">
      {!status ? <p role="status">Opening document…</p> : 'error' in status ? <div role="alert">
        <p>{status.error}</p>
        <button type="button" className="underline" onClick={() => { setStatus(null); setAttempt(value => value + 1); }}>Try again</button>
      </div> : status.text === null ? <p>Download this document to read the full file.</p> : format === 'markdown' ?
        <article className="agentsam-document-prose">
          <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
            a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
            img: ({ alt }) => alt ? <span>[{alt}]</span> : null,
          }}>{status.text}</Markdown>
        </article> : <pre className="agentsam-document-text">{status.text}</pre>}
    </div>
  </section>;
}
