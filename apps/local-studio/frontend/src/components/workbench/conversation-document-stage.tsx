import { useEffect, useState } from 'react';
import { Download, FileText } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { SideTab } from '@inneranimalmedia/agentsam-local-shared';
import { IconAction } from '@/components/ui/icon-action';
import { useCurrentUserState } from '@/lib/auth/use-current-user';
import { readChatAttachment, type ChatAttachmentReference } from '@/lib/content/chat-images';
import { documentPreviewFormat } from '@/lib/work/document-preview';

type DocumentResource = NonNullable<SideTab['attachedResource']>;

export function ConversationDocumentStage({ tab }: { tab: SideTab }) {
  const { user, isPending } = useCurrentUserState();
  const resource = tab.attachedResource;
  if (isPending) return <p role="status" className="p-4 text-sm">Opening document…</p>;
  if (!resource) return <p role="status" className="p-4 text-sm">Reopen this document from the conversation.</p>;
  if (resource.source.type === 'blob' && !user?.id) {
    return <p role="status" className="p-4 text-sm">Sign in to open this document.</p>;
  }
  const ownerId = resource.source.type === 'remote' ? resource.source.accountId : user?.id ?? '';
  const resourceId = resource.source.type === 'remote' ? resource.source.attachmentId : resource.source.blobId;
  return <DocumentReader
    key={JSON.stringify([ownerId, resourceId, resource.size, resource.mimeType])}
    resource={resource}
    accountId={ownerId}
    title={tab.title}
  />;
}

function DocumentReader({ resource, accountId, title }: { resource: DocumentResource; accountId: string; title: string }) {
  const [status, setStatus] = useState<{ blob: Blob; text: string | null } | { error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { source, name, mimeType, size, kind } = resource;
  const resourceId = source.type === 'remote' ? source.attachmentId : source.blobId;
  const format = documentPreviewFormat(name, mimeType);
  useEffect(() => {
    let active = true;
    const attachment: ChatAttachmentReference = {
      id: resourceId,
      name,
      mimeType,
      size,
      kind,
      source,
      lifetime: 'conversation',
    };
    void readChatAttachment(attachment, accountId)
      .then(async blob => {
        const text = format && blob.size <= 1_000_000 ? await blob.text() : null;
        if (active) setStatus({ blob, text });
      })
      .catch(() => { if (active) setStatus({ error: 'This document couldn’t be opened.' }); });
    return () => { active = false; };
  }, [accountId, attempt, format, kind, mimeType, name, resourceId, size, source]);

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
