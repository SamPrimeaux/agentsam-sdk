import { addCapabilityReference, MAX_COMPOSER_CAPABILITIES, type ComposerCapabilityReference } from '@/lib/work/composer-capability-reference';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MousePointer2, ArrowUp } from 'lucide-react';
import { AgentComposer, MiniAgentSam, type AnnotationSelection } from '@inneranimalmedia/agentsam-workbench/agent';
import { resolveAnnotationScope } from '@inneranimalmedia/agentsam-workbench/agent/annotation-selection';
import '@inneranimalmedia/agentsam-workbench/agent/mini-agentsam.css';
import { useWorkStore, type ComposerAttachment } from '@/lib/work/store';
import { useCurrentUserState } from '@/lib/auth/use-current-user';
import { stageChatImage, stageChatFile, MAX_CHAT_ATTACHMENTS_PER_MESSAGE, MAX_CHAT_IMAGES_PER_MESSAGE, isChatImageFile, isVisionChatImage } from '@/lib/content/chat-images';
import { mimeTypeForPath } from '@inneranimalmedia/agentsam-ide/workspace';
import { ComposerLibraryPicker } from '@/components/workbench/composer-library-picker';
import { IconAction } from '@/components/ui/icon-action';
import { PluginPicker } from './PluginPicker';
import { ModelSelect } from "@/components/workbench/model-select";

export const DESIGN_WORKSPACE_PROMPT_EVENT = 'agentsam:design-workspace-prompt' as const;
export type DesignWorkspacePromptRequest = {
  resourceId: string;
  revision: string;
  selectionId: string;
  prompt: string;
  handle?: () => Promise<void>;
  error?: string;
};

export function AnnotationToggle({className="", label="Annotate page", scopeId="side-stage"}:{className?:string; label?:string; scopeId?:string}={}) {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const update = (event: Event) => setActive(Boolean((event as CustomEvent<{ selecting: boolean }>).detail?.selecting));
    window.addEventListener('agentsam:annotation-state', update);
    return () => window.removeEventListener('agentsam:annotation-state', update);
  }, []);
  return <IconAction type="button" className={`as-nav-button as-side-stage-annotation ${className}`.trim()} data-annotation-control="" data-active={active ? 'true' : 'false'} aria-pressed={active} label={active ? 'Stop annotating' : label} hint={active ? 'Stop annotating (Esc)' : 'Select an element to annotate'} onClick={() => window.dispatchEvent(new CustomEvent('agentsam:annotate', { detail: { scopeId } }))}><MousePointer2 size={18} /></IconAction>;
}
export const REVEAL_CANVAS_CHAT = 'agentsam:reveal-canvas-chat';

export function AnnotationHelper() {
  const [selecting, setSelecting] = useState(false);
  const activeScopeId = useRef('side-stage');
  const annotationScope = useCallback(() => resolveAnnotationScope(document, activeScopeId.current), []);
  const [miniCapabilities, setMiniCapabilities] = useState<ComposerCapabilityReference[]>([]);
  const [miniAttachments, setMiniAttachments] = useState<ComposerAttachment[]>([]);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const { user } = useCurrentUserState();
  async function attachMiniFiles(files: File[]) {
    setUploadError('');
    let attached=0;
    const capacity = Math.max(0, MAX_CHAT_ATTACHMENTS_PER_MESSAGE - miniAttachments.length);
    if (!capacity) { setUploadError(`A message can include up to ${MAX_CHAT_ATTACHMENTS_PER_MESSAGE} attachments.`); return 0; }
    if (files.length > capacity) setUploadError(`Only ${capacity} more attachments fit in this message.`);
    let imageCount = miniAttachments.filter(item => isChatImageFile({ name: item.name, type: item.mimeType })).length;
    for (const file of files.slice(0, capacity)) {
      const inferredMime = file.type || mimeTypeForPath(file.name);
      const stagedFile = file.type === inferredMime ? file : new File([file], file.name, { type: inferredMime });
      const imageFile = isChatImageFile(stagedFile);
      if (imageFile && imageCount >= MAX_CHAT_IMAGES_PER_MESSAGE) {
        setUploadError(`A message can include up to ${MAX_CHAT_IMAGES_PER_MESSAGE} images.`);
        continue;
      }
      try {
        const ref = isVisionChatImage(stagedFile)
          ? await stageChatImage(stagedFile, user?.accountId || user?.id || '')
          : await stageChatFile(stagedFile, user?.accountId || user?.id || '');
        if (imageFile) imageCount += 1;
        attached++;
        setMiniAttachments(items => [...items, {
          ...ref, ...(imageFile ? { previewUrl: URL.createObjectURL(stagedFile) } : {}),
        }]);
      } catch (error) {
        setUploadError(error instanceof Error ? error.message : 'Could not attach file');
      }
    }
    return attached;
  }
  useEffect(() => {
    if (!selecting) return;
    setMiniAttachments(items => { items.forEach(item => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); }); return []; });
    setUploadError('');
    setMiniCapabilities([]);
  }, [selecting]);
  useEffect(() => {
    const toggle = (event: Event) => {
      const requestedScopeId = (event as CustomEvent<{ scopeId?: string }>).detail?.scopeId;
      if (requestedScopeId) activeScopeId.current = requestedScopeId;
      setSelecting((value) => !value);
    };
    window.addEventListener('agentsam:annotate', toggle);
    return () => window.removeEventListener('agentsam:annotate', toggle);
  }, []);
  useEffect(() => { window.dispatchEvent(new CustomEvent('agentsam:annotation-state', { detail: { selecting } })); }, [selecting]);
  const activeMode = useWorkStore.getState().runModes[useWorkStore.getState().activeChatId] ?? 'agent';
  return <>
    <input type="file" ref={fileInput} hidden multiple onChange={event => {
      const files = Array.from(event.currentTarget.files || []);
      event.currentTarget.value = '';
      void attachMiniFiles(files);
    }}/>
    <MiniAgentSam selecting={selecting} onSelectingChange={setSelecting} scope={annotationScope} onSubmit={async (prompt, selection: AnnotationSelection) => {
    const store = useWorkStore.getState();
    // A specialist editor may claim this contextual prompt and execute it through
    // its own authenticated domain API. The shared MiniAgentSam remains the only UI.
    if (selection.resource?.kind === 'design-canvas' && selection.resource.appId === 'agentsam-local-studio' && selection.resource.revision && !miniAttachments.length && !miniCapabilities.length) {
      const request: DesignWorkspacePromptRequest = {
        resourceId: selection.resource.id,
        revision: selection.resource.revision,
        selectionId: selection.id,
        prompt,
      };
      window.dispatchEvent(new CustomEvent(DESIGN_WORKSPACE_PROMPT_EVENT, { detail: request }));
      if (request.handle) { await request.handle(); return 'Canvas edit started.'; }
      if (request.error) throw new Error(request.error);
    }
    const specialty = annotationScope()?.hasAttribute('data-specialty-canvas');
    const id = store.activeChatId || (specialty ? store.startChat() : '');
    if (!id) throw new Error('Open a conversation first.');
    // Keep the selected resource structured: the user's visible draft stays clean.
    // Sending the main chat attaches this context to the message envelope.
    if ((store.pendingComposerAttachments[id]?.length??0)+miniAttachments.length>MAX_CHAT_ATTACHMENTS_PER_MESSAGE) throw new Error('Remove some attachments from the main draft first.');
    if (new Set([...(store.pendingComposerCapabilities[id]??[]),...miniCapabilities].map(item=>item.id)).size>MAX_COMPOSER_CAPABILITIES) throw new Error('Remove some capabilities from the main draft first.');
    for(const reference of miniCapabilities) store.addComposerCapability(id, reference);
    setMiniCapabilities([]);
    store.setPendingAnnotations(id, items => [...items, {
      id: crypto.randomUUID(), label: selection.label, page: selection.page,
      tag: selection.tag,
      text: [
        selection.resource ? `Resource ${selection.resource.kind}: ${selection.resource.id}${selection.resource.revision ? ` @ revision ${selection.resource.revision}` : ''}` : '',
        `Selected ${selection.tag}: ${selection.id}`,
        selection.text,
      ].filter(Boolean).join(' · '),
      point: selection.point, object: selection.object,
    }].slice(-8));
    if (miniAttachments.length) {
      store.setPendingComposerAttachments(id, items => [...items, ...miniAttachments].slice(0, 20));
      setMiniAttachments([]);
    }
    store.setDraft(id, [store.drafts[id], prompt].filter(Boolean).join('\n\n'));
    if (specialty) {
      window.dispatchEvent(new Event(REVEAL_CANVAS_CHAT));
      if (store.sideFocused) store.setSideFocused(false);
    } else if (window.matchMedia('(max-width: 1099px)').matches) {
      store.setWorkSurface('chat');
      store.setSideOpen(false);
    }
  }} renderComposer={({ value, onChange, onSend, busy, expanded }) => <PluginPicker
    value={value} onChange={onChange}
    onAttach={() => fileInput.current?.click()}
    onLibrary={() => setLibraryOpen(true)}
    onCapabilitySelect={reference=>setMiniCapabilities(items=>addCapabilityReference(items,reference))}
    onImage={() => {
      const store = useWorkStore.getState(); const targetId = store.activeChatId;
      if (!targetId) return;
      if (value.trim()) store.setDraft(targetId, [store.drafts[targetId], value].filter(Boolean).join('\n\n'));
      window.dispatchEvent(new CustomEvent('agentsam:composer-image-mode', { detail: { targetId } }));
    }}
    onWebSearch={() => useWorkStore.getState().openSideTab('browser', { ephemeral: false })}
    onProject={() => window.dispatchEvent(new Event('agentsam:open-project-picker:' + useWorkStore.getState().activeChatId))}
    activeMode={activeMode}
    onModeChange={mode => { const store = useWorkStore.getState(); if (store.activeChatId) store.setRunMode(store.activeChatId, mode); }}
    contextLabel="Selected annotation"
  >{({ trigger, onKeyDown, onSelect }) => <>
    {!!miniCapabilities.length && <div className="as-composer-capability-list">{miniCapabilities.map(item=><span key={item.id} className="as-composer-capability-chip">{item.label}<button type="button" aria-label={"Remove "+item.label} onClick={()=>setMiniCapabilities(items=>items.filter(ref=>ref.id!==item.id))}>×</button></span>)}</div>}
    {!!miniAttachments.length && <div className="mini-agentsam-attachment-previews" aria-label="Annotation attachments">
      {miniAttachments.map(file => <div key={file.id} className="mini-agentsam-attachment-card">
        {file.previewUrl ? <img src={file.previewUrl} alt={file.name} /> : <span aria-hidden="true">▤</span>}
        <span title={file.name}>{file.name}</span>
        <button type="button" aria-label={`Remove ${file.name}`} onClick={() => setMiniAttachments(items => {
          const hit = items.find(item => item.id === file.id);
          if (hit?.previewUrl) URL.revokeObjectURL(hit.previewUrl);
          return items.filter(item => item.id !== file.id);
        })}>×</button>
      </div>)}
    </div>}
    {uploadError && <p role="alert" className="mini-agentsam-upload-error">{uploadError}</p>}
    <AgentComposer
    maxHeight={expanded ? 720 : 120}
    value={value}
    onChange={onChange}
    onSend={onSend}
    disabled={busy}
    placeholder="Ask AgentSam"
    toolbarStart={trigger}
    toolbarEnd={<ModelSelect compact />}
    containerClassName={"mini-agentsam-composer" + (value.trim() ? " has-draft" : "")}
    onFilesDrop={async files => { await attachMiniFiles(files); }}
    dropHint="Drop files to attach"
    inputClassName="mini-agentsam-input"
    toolbarClassName="mini-agentsam-toolbar"
    sendControl={<button className="mini-agentsam-send" data-composer-send="" type="button" aria-label="Add annotation to conversation" disabled={busy || !value.trim()} onClick={onSend}><ArrowUp aria-hidden="true" size={18} strokeWidth={2.2} /></button>}
    textareaProps={{ onKeyDown, onInput: (event) => onSelect(event.currentTarget.selectionStart), onSelect: (event) => onSelect(event.currentTarget.selectionStart) }}
  /></>}</PluginPicker>} />
    <ComposerLibraryPicker open={libraryOpen} onClose={() => setLibraryOpen(false)} onAttach={attachMiniFiles}/>
  </>;
}

