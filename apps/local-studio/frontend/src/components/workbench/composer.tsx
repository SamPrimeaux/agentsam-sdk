import { nativeOriginalBridge, pickNativeOriginalEntries } from '@/lib/content/native-original-client';
import { isOffline } from '@/lib/connectivity';
import { ASK_AGENTSAM_LAUNCH_EVENT } from '@inneranimalmedia/agentsam-workbench/widgets';
import { useEffect, useRef, useState } from "react";
import { AudioLines, ArrowUp, CloudUpload, FolderOpen, ImagePlus, Maximize2, Mic, FileCode, FileText, Monitor, Palette, Paperclip, Pause, Play, Plug, Square, Target, Trash2, Workflow, X } from "lucide-react";
import { AgentComposer, GoalStatusStrip } from "@inneranimalmedia/agentsam-workbench/agent";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ModelSelect } from "@/components/workbench/model-select";
import { CodeApprovalMenu } from "./code-approval-menu";
import { cn, formatElapsed } from "@/lib/utils";
import { defaultRunModeForTarget, useWorkStore, type ComposerAttachment, type PendingAnnotation } from "@/lib/work/store";
import { PluginPicker } from '../../../agentsam/PluginPicker';
import { ProjectPicker } from '../../../agentsam/ProjectPicker';
import { toast } from "sonner";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { MEDIA_LIMITS } from "@inneranimalmedia/agentsam-assets-core";
import { resolveChatImages, reconcileChatOriginal, readChatAttachment, maxChatFileBytes, stageChatImage, stageChatFile, makeChatAttachmentDurable, MAX_CHAT_ATTACHMENTS_PER_MESSAGE, MAX_CHAT_IMAGES_PER_MESSAGE, MAX_CHAT_IMAGE_BYTES, isChatImageFile, isVisionChatImage, isTextChatFile, type ChatImagePayload, type ChatAttachmentReference } from "@/lib/content/chat-images";
import { mediaKindForPath, mimeTypeForPath } from "@inneranimalmedia/agentsam-ide/workspace";
import { ImageLightbox } from "@/components/workbench/image-lightbox";
import { CHAT_IMAGE_DROP_EVENT, takeChatImages } from "@/lib/content/chat-drop-queue";
import { ComposerLibraryPicker } from "./composer-library-picker";
import { isPackagedDesktop } from "@/lib/desktop/tauri";
import { buildNavigateDeepLink } from "@/lib/desktop/open-deep-link";
import { VoiceMode as VoiceSession } from "./voice-mode";
import { startDictation, canDictate } from "./voice-session";
import "./work-voice.css";
import { MAX_COMPOSER_CAPABILITIES, type ComposerCapabilityReference } from "@/lib/work/composer-capability-reference";
import { CREATION_SKILL_LABELS } from "@/lib/work/creation-skill";

const EMPTY_PENDING_ATTACHMENTS: ComposerAttachment[] = [];
const EMPTY_PENDING_CAPABILITIES: ComposerCapabilityReference[] = [];
const EMPTY_PENDING_ANNOTATIONS: PendingAnnotation[] = [];

const RUN_MODE_PLACEHOLDERS = {
  agent: "Work on anything…",
  plan: "Describe what you want to plan…",
  debug: "Describe the bug — evidence first, then a targeted fix",
  multitask: "Coordinate parallel work…",
  ask: "Ask anything…",
} as const;

export function Composer({
  targetId,
  targetKind,
  placeholder = "Work with AgentSam",
  onSubmit,
  onCancel,
  busy,
  contextLabel,
  workMode = false,
  showWorkShortcuts = false,
  artifactContext,
  contextual = false,
  codeMode = false,
}: {
  targetId: string;
  targetKind: "chat" | "side";
  placeholder?: string;
  onSubmit?: (message: { text: string; attachments: ChatAttachmentReference[]; images: ChatImagePayload[] }) => Promise<void>;
  onCancel?: () => void;
  busy?: boolean;
  contextLabel?: string;
  workMode?: boolean;
  /** Work context actions and the web-to-desktop handoff below the canonical composer. */
  showWorkShortcuts?: boolean;
  artifactContext?: { id: string; title: string };
  /** Compact contextual composer; retains the canonical model and plugin picker. */
  contextual?: boolean;
  codeMode?: boolean;
}) {
  const value = useWorkStore((s) => s.drafts[targetId] ?? "");
  const creationSkill = useWorkStore((s) => s.draftCreationSkills[targetId]);
  const removeCreationSkill = useWorkStore((s) => s.removeCreationSkill);
  const { user } = useCurrentUserState();
  const [staging, setStaging] = useState(false);
  const stagingRef = useRef(false);
  const [libraryOpen,setLibraryOpen] = useState(false);
  const [voiceOpen,setVoiceOpen] = useState(false);
  const [imageMode,setImageMode] = useState(false);
  const [dictating,setDictating] = useState(false);
  const dictationStop = useRef<(() => void) | null>(null);
  useEffect(() => () => { dictationStop.current?.(); }, []);
  const setDraft = useWorkStore((s) => s.setDraft);
  const send = useWorkStore((s) => s.send);
  const stop = useWorkStore((s) => s.stop);
  const workStreaming = useWorkStore((s) => s.streamingIds.includes(targetId));
  const [submitting, setSubmitting] = useState(false);
  const streaming = busy ?? workStreaming;
  const cancel = () => onCancel ? onCancel() : stop(targetId);
  // One persisted FIFO queue per conversation, owned by the existing Work store.
  const queued = useWorkStore(s => s.followupQueue);
  const targetQueue = queued.filter(item => item.targetId === targetId);
  const removeFollowup = useWorkStore(s => s.removeFollowup);
  const queuePaused = useWorkStore(s => s.pausedQueueTargets.includes(targetId));
  const resumeFollowups = useWorkStore(s => s.resumeFollowups);
  const runMode = useWorkStore((s) => s.runModes[targetId] ?? defaultRunModeForTarget(targetKind));
  const setRunMode = useWorkStore((s) => s.setRunMode);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const photosRef = useRef<HTMLInputElement>(null);
  const goal = useWorkStore((s) => targetKind === "chat" ? s.goals[targetId] : undefined);
  const clearGoal = useWorkStore((s) => s.clearGoal);
  const toggleGoalPaused = useWorkStore((s) => s.toggleGoalPaused);
  const openSideTab = useWorkStore((s) => s.openSideTab);
  const [now, setNow] = useState(Date.now());

  // Store-backed pending references: moving this same composer from Chat to a
  // floating full-view window must NOT drop unsent files or image previews.
  const storedAttachments = useWorkStore((s) => s.pendingComposerAttachments[targetId] ?? EMPTY_PENDING_ATTACHMENTS);
  const attachmentAccount = user?.accountId || user?.id || '';
  const pendingAttachments = storedAttachments.filter(ref => attachmentAccount && ref.source.accountId === attachmentAccount);
  const [unverifiedOriginals,setUnverifiedOriginals] = useState<Set<string>>(()=>new Set());
  useEffect(()=>{
    const controller = new AbortController();
    const refs = storedAttachments.filter(ref=>attachmentAccount && ref.source.accountId===attachmentAccount);
    void (async()=>{
      const unavailable = new Set<string>();
      for (const ref of refs) {
        if (controller.signal.aborted) return;
        try { if (!await reconcileChatOriginal(ref,attachmentAccount,controller.signal)) unavailable.add(ref.id); }
        catch { unavailable.add(ref.id); }
      }
      if (!controller.signal.aborted) setUnverifiedOriginals(unavailable);
    })();
    return ()=>controller.abort();
  },[storedAttachments,attachmentAccount]);
  const pendingCapabilities = useWorkStore(s=>s.pendingComposerCapabilities[targetId]??EMPTY_PENDING_CAPABILITIES);
  const addCapability = useWorkStore(s=>s.addComposerCapability);
  const removeCapability = useWorkStore(s=>s.removeComposerCapability);
  const pendingAnnotations = useWorkStore((s) => s.pendingAnnotations[targetId] ?? EMPTY_PENDING_ANNOTATIONS);
  const setPendingAttachments = (next: ComposerAttachment[] | ((current: ComposerAttachment[]) => ComposerAttachment[])) =>
    useWorkStore.getState().setPendingComposerAttachments(targetId, next);

  useEffect(() => {
    if (!goal || goal.status !== "active") return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [goal?.id, goal?.status]);

  async function onFiles(files: FileList | File[] | null) {
    if (!files?.length) return 0;
    if (stagingRef.current) { toast.message("Wait for the current attachments to finish staging, then add more files."); return 0; }
    stagingRef.current = true;
    setStaging(true);
    const next: typeof pendingAttachments = [];
    try {
      const currentAttachments = (useWorkStore.getState().pendingComposerAttachments[targetId] ?? pendingAttachments).filter(ref=>ref.source.accountId===attachmentAccount);
      const capacity = Math.max(0, MAX_CHAT_ATTACHMENTS_PER_MESSAGE - currentAttachments.length);
      const selected = Array.from(files);
      if (!capacity) {
        toast.error(`A message can include up to ${MAX_CHAT_ATTACHMENTS_PER_MESSAGE} attachments.`);
        return 0;
      }
      if (selected.length > capacity) toast.message(`Only the first ${capacity} file(s) were added. The limit is ${MAX_CHAT_ATTACHMENTS_PER_MESSAGE} per message.`);
      let imageCount = currentAttachments.filter(attachment => isChatImageFile({ name: attachment.name, type: attachment.mimeType })).length;
      let imageBytes = currentAttachments.reduce((sum, attachment) => attachment.kind === 'image' ? sum + attachment.size : sum, 0);
      let attachedNonVisionImage = false;
      for (const file of selected.slice(0, capacity)) {
        const inferredMime = !file.type || file.type === 'application/octet-stream' ? mimeTypeForPath(file.name) : file.type;
        const stagedFile = file.type === inferredMime ? file : new File([file], file.name, { type: inferredMime });
        const imageFile = isChatImageFile(stagedFile);
        let countedImage = false;
        try {
          if (imageFile && imageCount >= MAX_CHAT_IMAGES_PER_MESSAGE) {
            toast.error(`A message can include up to ${MAX_CHAT_IMAGES_PER_MESSAGE} images.`);
            continue;
          }
          if (imageFile) { imageCount += 1; countedImage = true; }
          const visionImage = isVisionChatImage(stagedFile);
          if (visionImage) {
            if (imageBytes + stagedFile.size > MEDIA_LIMITS.image.bytesTotal) throw new Error(`Images in one message can total up to ${Math.round(MEDIA_LIMITS.image.bytesTotal / (1024 * 1024))} MB.`);
            const image = await stageChatImage(stagedFile, user?.accountId || user?.id || '');
            imageBytes += image.size;
            next.push({ ...image, previewUrl: URL.createObjectURL(stagedFile) });
            continue;
          }
          // Keep every supported file as an account-local attachment. Browser-renderable
          // images, video, audio and PDFs also receive a local preview.
          if (imageFile) attachedNonVisionImage = true;
          const attachment = await stageChatFile(stagedFile, user?.accountId || user?.id || '');
          const previewKind = mediaKindForPath(stagedFile.name, stagedFile.type);
          let previewUrl: string | undefined;
          if (previewKind) {
            try { previewUrl = URL.createObjectURL(stagedFile); } catch { /* Keep the attachment even if a preview URL is unavailable. */ }
          }
          next.push({ ...attachment, ...(previewUrl ? { previewUrl } : {}) });
        } catch (reason) {
          if (countedImage) imageCount = Math.max(0, imageCount - 1);
          toast.error(reason instanceof Error ? reason.message : 'Could not attach ' + file.name);
        }
      }
      setPendingAttachments(previous => [...previous.filter(ref=>ref.source.accountId!==attachmentAccount), ...[...previous.filter(ref=>ref.source.accountId===attachmentAccount),...next].slice(0,MAX_CHAT_ATTACHMENTS_PER_MESSAGE)]);
      if (attachedNonVisionImage) toast.message('Some image formats were attached as files. PNG, JPEG, WebP, AVIF and SVG images up to 5 MB are sent as visual context.');
      return next.length;
    } catch (error) {
      for (const image of next) if (image.previewUrl) URL.revokeObjectURL(image.previewUrl);
      toast.error(error instanceof Error ? error.message : "Could not attach this image.");
      return 0;
    } finally {
      stagingRef.current = false;
      setStaging(false);
    }
  }

  async function pickFilesInPlace() {
    if (stagingRef.current || submitting || streaming) return;
    if (!nativeOriginalBridge()) { fileRef.current?.click(); return; }
    const accountId = user?.accountId || '';
    const existing = (useWorkStore.getState().pendingComposerAttachments[targetId] ?? []).filter(ref=>ref.source.accountId===accountId);
    const capacity = MAX_CHAT_ATTACHMENTS_PER_MESSAGE - existing.length;
    if (capacity <= 0) { toast.error('Attachment limit reached.'); return; }
    stagingRef.current = true;
    setStaging(true);
    try {
      const entries = await pickNativeOriginalEntries(accountId, capacity);
      if (entries === null) { stagingRef.current = false; fileRef.current?.click(); return; }
      let imageCount = existing.filter(ref => isChatImageFile({name:ref.name,type:ref.mimeType})).length;
      let imageBytes = existing.reduce((sum,ref) => sum+(ref.kind==='image'?ref.size:0),0);
      const next: ComposerAttachment[] = [];
      for (const entry of entries) {
        const mime = entry.mime || mimeTypeForPath(entry.name);
        const file = {name:entry.name,type:mime,size:entry.bytes};
        const image = isChatImageFile(file);
        if (image && imageCount >= MAX_CHAT_IMAGES_PER_MESSAGE) { toast.error('Image attachment limit reached.'); continue; }
        if (file.size > maxChatFileBytes(file)) { toast.error(entry.name + ' exceeds the attachment size limit.'); continue; }
        const vision = isVisionChatImage(file);
        if (vision && imageBytes+file.size > MEDIA_LIMITS.image.bytesTotal) { toast.error('Image attachment byte limit reached.'); continue; }
        const ref: ChatAttachmentReference = {
          id:crypto.randomUUID(),name:entry.name,size:entry.bytes,mimeType:mime,kind:vision?'image':'file',
          sha256:entry.sha256,source:{type:'blob',blobId:entry.ref,accountId,storage:'native'},lifetime:'conversation',
        };
        let previewUrl: string | undefined;
        try {
          if (vision) previewUrl = URL.createObjectURL(await readChatAttachment(ref,accountId));
        } catch { /* Reference remains available; do not copy to another store. */ }
        next.push({...ref,...(previewUrl?{previewUrl}:{})});
        if (image) imageCount++;
        if (vision) imageBytes+=file.size;
      }
      setPendingAttachments(previous => [...previous.filter(ref=>ref.source.accountId!==accountId), ...[...previous.filter(ref=>ref.source.accountId===accountId),...next].slice(0,MAX_CHAT_ATTACHMENTS_PER_MESSAGE)]);
    } catch(error) {
      toast.error(error instanceof Error ? error.message : 'Could not select native originals.');
    } finally {
      stagingRef.current = false;
      setStaging(false);
    }
  }

  useEffect(() => {
    const takePending = (event?: Event) => {
      // Wait until desktop identity has resolved before consuming queued Files.
      if (!user?.id) return;
      const intended = (event as CustomEvent<{ targetId: string }> | undefined)?.detail?.targetId;
      if (intended && intended !== targetId) return;
      const files = takeChatImages(targetId);
      if (files.length) void onFiles(files);
    };
    window.addEventListener(CHAT_IMAGE_DROP_EVENT, takePending);
    takePending();
    return () => window.removeEventListener(CHAT_IMAGE_DROP_EVENT, takePending);
    // Staging function is local by design: files are transferred once to this composer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetId, user?.id]);

  function removeAttachment(id: string) {
    const hit = (useWorkStore.getState().pendingComposerAttachments[targetId] ?? []).find((a) => a.id === id);
    if (hit?.previewUrl) URL.revokeObjectURL(hit.previewUrl);
    setPendingAttachments((previous) => previous.filter((a) => a.id !== id));
  }

  async function makeOriginalAvailable(attachment: ComposerAttachment) {
    if (attachment.source.type !== "blob" || stagingRef.current || submitting || streaming) return;
    if (isOffline()) { toast.message("Connect to make this original available across devices."); return; }
    const accountId = user?.accountId || user?.id || "";
    const originalBlobId = attachment.source.blobId;
    stagingRef.current = true;
    setStaging(true);
    try {
      const durable = await makeChatAttachmentDurable(attachment, accountId);
      // Keep the logical attachment, its local preview, and the draft.
      setPendingAttachments(current => current.map(item =>
        item.id === attachment.id && item.source.type === "blob" && item.source.blobId === originalBlobId
          ? {...item, ...durable, previewUrl: item.previewUrl} : item));
      toast.success("Original is now available across devices.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not upload the original. The local copy is retained.");
    } finally {
      stagingRef.current = false;
      setStaging(false);
    }
  }

  async function submitWithAttachments() {
    if (imageMode) { await generateImage(); return; }
    if ((pendingAnnotations.length || artifactContext || pendingAttachments.length || pendingCapabilities.length) && isOffline()) {
      toast.message('Your context will stay attached. Send it when this conversation is online.');
      return;
    }
    if (streaming && (onSubmit || pendingAttachments.length || pendingCapabilities.length)) {
      toast.message('This request stays in your draft until the current operation finishes.');
      return;
    }
    if (staging || submitting || (!value.trim() && !pendingAttachments.length && !pendingAnnotations.length && !pendingCapabilities.length)) return;
    if (onSubmit) {
      if (pendingCapabilities.length) { toast.error('Use the main conversation to run connected capabilities.'); return; }
      setSubmitting(true);
      const submittedAttachments = [...pendingAttachments];
      const submittedIds = new Set(submittedAttachments.map((attachment) => attachment.id));
      try {
        const attachments = submittedAttachments.map(({ previewUrl: _previewUrl, ...ref }) => ref);
        const images = await resolveChatImages(attachments, user?.accountId || user?.id || "");
        await onSubmit({ text: value.trim(), attachments, images });
        // Preserve anything typed or attached while the operation was being accepted.
        if (useWorkStore.getState().drafts[targetId] === value) setDraft(targetId, "");
        for (const attachment of submittedAttachments) if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
        setPendingAttachments((current) => current.filter((attachment) => !submittedIds.has(attachment.id)));
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "The instruction could not be sent. Your draft is retained.");
      } finally { setSubmitting(false); }
      return;
    }
    if (artifactContext) {
      const page = 'artifact:slides:' + artifactContext.id;
      useWorkStore.getState().setPendingAnnotations(targetId, current => current.some(item => item.page === page) ? current : [...current, {
        id: crypto.randomUUID(), page, tag: 'slides', label: artifactContext.title, text: artifactContext.title,
      }].slice(-8));
    }
    const submittedAttachments = [...pendingAttachments];
    void send(targetId, targetKind, undefined, {
      accountId:user?.accountId || user?.id || "",
      capabilities:pendingCapabilities,
      attachments:submittedAttachments.map(({previewUrl:_previewUrl,...ref})=>ref),
    });
  }

  function webSearch() {
    const state = useWorkStore.getState();
    const id = state.openSideTab('browser', { ephemeral: false });
    if (value.trim()) state.setTabUrl(id, 'https://duckduckgo.com/?q=' + encodeURIComponent(value.trim()));
  }
  const activeProjectName = useWorkStore((state) => state.projects.find((item) => item.id === state.activeProjectId)?.name ?? null);
  function openProject() {
    window.dispatchEvent(new Event('agentsam:open-project-picker:' + targetId));
  }
  function openDesktopApp() {
    const currentPath = window.location.pathname + window.location.search;
    const deepLink = buildNavigateDeepLink(currentPath);
    if (!deepLink) {
      toast.error("This page cannot be handed off to AgentSam Desktop.");
      return;
    }
    window.location.assign(deepLink);
  }
  useEffect(() => {
    const fromMini = (event: Event) => {
      const requestedId = (event as CustomEvent<{ targetId: string }>).detail?.targetId;
      if (requestedId === targetId) setImageMode(true);
    };
    window.addEventListener('agentsam:composer-image-mode', fromMini);
    return () => window.removeEventListener('agentsam:composer-image-mode', fromMini);
  }, [targetId]);
  useEffect(() => {
    const onLaunch = (event: Event) => {
      const target = (event as CustomEvent<{ target?: string }>).detail?.target;
      if (target === 'camera') cameraRef.current?.click();
      else if (target === 'photos') photosRef.current?.click();
      else if (target === 'voice') setVoiceOpen(true);
      else if (target === 'chat') document.querySelector<HTMLElement>('[data-qa-region="work-composer"] textarea, [data-qa-region="work-composer"] [contenteditable="true"]')?.focus();
    };
    window.addEventListener(ASK_AGENTSAM_LAUNCH_EVENT, onLaunch);
    return () => window.removeEventListener(ASK_AGENTSAM_LAUNCH_EVENT, onLaunch);
  }, []);
  function beginDictation() {
    if (dictating) { dictationStop.current?.(); dictationStop.current = null; setDictating(false); return; }
    if (!canDictate()) { toast.error('Dictation is not supported by this browser.'); return; }
    setDictating(true);
    dictationStop.current = startDictation(text => {
      const current = useWorkStore.getState().drafts[targetId] || '';
      setDraft(targetId, [current.trim(), text].filter(Boolean).join(' '));
      setDictating(false);
    }, message => {
      if (!message.startsWith('Listening')) { setDictating(false); toast.message(message); }
    });
  }
  async function generateImage() {
    const prompt = value.trim();
    if (!prompt || submitting || staging) return;
    setSubmitting(true);
    try {
      // This is the existing image-generation runtime, not a fabricated chat-only image mode.
      const response = await fetch('/api/admin/agentsam/chat', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ message: prompt, task_type: 'image_generation', mode: 'image', lane: 'image',
          workflow_key: 'commerce_creative_studio', context: { page: '/admin/agentsam',
            task_type: 'image_generation', mode: 'image', lane: 'image', workflow_key: 'commerce_creative_studio' } }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.ai?.image_base64) throw new Error(String(body.ai?.error_code || body.error || 'Image generation is not configured or returned no artwork.'));
      const base64 = String(body.ai.image_base64).split(',').pop() || '';
      const decoded = atob(base64);
      const bytes = Uint8Array.from(decoded, char => char.charCodeAt(0));
      const mime = String(body.ai.mime_type || 'image/png');
      const file = new File([bytes], 'agentsam-generated-' + Date.now() + (mime === 'image/jpeg' ? '.jpg' : '.png'), { type: mime });
      const currentAttachments = useWorkStore.getState().pendingComposerAttachments[targetId] ?? [];
      const imageCount = currentAttachments.filter(attachment => isChatImageFile({ name: attachment.name, type: attachment.mimeType })).length;
      if (currentAttachments.length >= MAX_CHAT_ATTACHMENTS_PER_MESSAGE) throw new Error(`A message can include up to ${MAX_CHAT_ATTACHMENTS_PER_MESSAGE} attachments.`);
      if (imageCount >= MAX_CHAT_IMAGES_PER_MESSAGE) throw new Error(`A message can include up to ${MAX_CHAT_IMAGES_PER_MESSAGE} images.`);
      if (file.size > MAX_CHAT_IMAGE_BYTES) throw new Error('The image exceeds the 5 MB message attachment limit.');
      const asset = await stageChatImage(file, user?.accountId || user?.id || '');
      setPendingAttachments(items => [...items, { ...asset, previewUrl: URL.createObjectURL(file) }].slice(0,MAX_CHAT_ATTACHMENTS_PER_MESSAGE));
      if (useWorkStore.getState().drafts[targetId] === value) setDraft(targetId, '');
      setImageMode(false);
      toast.success('Image generated and attached for review.');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Image generation could not run.'); }
    finally { setSubmitting(false); }
  }

  const creationSkillChip = creationSkill ? (
    <div className="as-composer-context-chip as-composer-creation-chip" data-composer-skill={creationSkill.kind}>
      {creationSkill.kind === "plugin" ? <Plug size={14} aria-hidden="true" /> : <Workflow size={14} aria-hidden="true" />}
      <span>{CREATION_SKILL_LABELS[creationSkill.kind]}</span>
      <IconAction type="button" size="icon-sm" variant="ghost" className="as-composer-context-remove"
        label={`Remove ${CREATION_SKILL_LABELS[creationSkill.kind]} skill`}
        onClick={() => removeCreationSkill(targetId)}>
        <X className="size-3.5" />
      </IconAction>
    </div>
  ) : null;

  const attachmentPreview = (pendingAttachments.length || pendingAnnotations.length || pendingCapabilities.length) ? (
    <div className="as-composer-attachment-preview" role="group" aria-label="Message context and attached files">
      {!!pendingCapabilities.length && <div className="as-composer-capability-list" aria-label="Selected capabilities">
        {pendingCapabilities.map(reference=><span key={reference.id} className="as-composer-capability-chip">
          <Plug size={14} aria-hidden="true"/><span title={reference.label}>{reference.label}</span>
          <IconAction type="button" variant="ghost" size="icon-sm" label={'Remove '+reference.label} onClick={()=>removeCapability(targetId,reference.id)}><X size={13}/></IconAction>
        </span>)}
      </div>}
      <div className="as-composer-attachment-grid">
        {pendingAnnotations.map(annotation => annotation.tag === "design-code-handoff" ? (
          <div key={annotation.id} className="as-composer-context-chip" title="Design Canvas context" data-composer-context="design">
            <Palette size={14} aria-hidden="true" />
            <span>Design</span>
            <IconAction type="button" size="icon-sm" variant="ghost" className="as-composer-context-remove"
              label="Remove Design context"
              onClick={() => useWorkStore.getState().setPendingAnnotations(targetId, items => items.filter(item => item.id !== annotation.id))}>
              <X className="size-3.5"/>
            </IconAction>
          </div>
        ) : (
          <div key={annotation.id} className="group relative flex h-[66px] max-w-56 min-w-0 items-center gap-2 rounded-xl border border-border bg-card px-2 pr-8 text-foreground shadow-sm" title={annotation.page}>
            <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-muted text-sm" aria-hidden="true">⌖</span>
            <div className="min-w-0">
              <span className="block truncate text-xs font-medium">{annotation.label || 'Selected annotation'}</span>
              <span className="block truncate text-[10px] text-muted-foreground">{annotation.object ? 'CAD object' : annotation.tag} · Annotation</span>
            </div>
            <IconAction type="button" size="icon-sm" variant="ghost" className="absolute right-1 top-1 size-6 rounded-md"
              label={`Remove annotation ${annotation.label}`}
              onClick={() => useWorkStore.getState().setPendingAnnotations(targetId, items => items.filter(item => item.id !== annotation.id))}>
              <X className="size-3.5"/>
            </IconAction>
          </div>
        ))}
        {pendingAttachments.map((attachment) => {
          const mediaKind=mediaKindForPath(attachment.name,attachment.mimeType);
          const imagePreview=Boolean(attachment.previewUrl&&mediaKind==='image');
          const videoPreview=Boolean(attachment.previewUrl&&mediaKind==='video');
          const audioPreview=Boolean(attachment.previewUrl&&mediaKind==='audio');
          const codePreview=!mediaKind&&isTextChatFile(attachment.name,attachment.mimeType);
          const fileExtension=attachment.name.split('.').pop()?.slice(0,8).toUpperCase()||'FILE';
          return <div key={attachment.id} title={attachment.name} data-attachment-kind={mediaKind||'file'} data-preview-kind={mediaKind||'file'} data-file-extension={fileExtension}
            className={cn('as-composer-attachment-card group relative flex h-[66px] w-full min-w-0 items-center gap-2 rounded-xl border border-border bg-card px-2 pr-8 text-foreground shadow-sm',audioPreview&&'as-composer-attachment-card--audio')}>
            {imagePreview ? (contextual ? (
              <img src={attachment.previewUrl} alt={attachment.name} className="size-12 shrink-0 rounded-md bg-muted object-cover" />
            ) : (
              <ImageLightbox
                src={attachment.previewUrl!}
                alt={attachment.name}
                attachment={attachment.kind === "image" ? attachment : undefined}
                chatId={targetKind === "chat" ? targetId : useWorkStore.getState().activeChatId}
                assistant={<Composer targetId={targetId} targetKind={targetKind} placeholder="Ask about this file" contextLabel={"Image: " + attachment.name} contextual />}
                triggerClassName="size-12 shrink-0 overflow-hidden rounded-md bg-muted"
              >
                <img src={attachment.previewUrl} alt="" className="size-full object-cover" />
              </ImageLightbox>
            )) : videoPreview ? (
              <a href={attachment.previewUrl!} target="_blank" rel="noreferrer" aria-label={'Open '+attachment.name}
                className="size-12 shrink-0 overflow-hidden rounded-md bg-muted">
                <video src={attachment.previewUrl} muted playsInline preload="metadata" aria-label={attachment.name}
                  className="size-full object-cover" />
              </a>
            ) : audioPreview ? (
              <div className="flex min-w-0 items-center gap-2"><AudioLines size={25} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                <audio src={attachment.previewUrl} controls preload="none" aria-label={attachment.name} className="h-8 w-28 max-w-full" />
              </div>
            ) : mediaKind==='pdf'&&attachment.previewUrl ? (
              <a href={attachment.previewUrl} target="_blank" rel="noreferrer" aria-label={'Open '+attachment.name}
                className="grid size-12 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground"><FileText size={27}/></a>
            ) : codePreview ? <FileCode className="size-8 shrink-0 text-muted-foreground" aria-hidden="true" /> : <FileText className="size-8 shrink-0 text-muted-foreground" aria-hidden="true" />}
            <div className="min-w-0"><span className="block truncate text-xs font-medium">{attachment.name}</span>
              <span className="text-[10px] text-muted-foreground">{mediaKind ? mediaKind.toUpperCase() : attachment.kind === 'image' ? 'Image' : fileExtension} · {Math.ceil(attachment.size / 1024)} KB · {unverifiedOriginals.has(attachment.id) ? "Original not verified · reattach if needed" : attachment.source.type === "remote" ? "Across devices" : attachment.source.storage === "native" ? "Original location" : "On this device"}</span></div>
            {attachment.source.type === "blob" && <IconAction type="button" size="icon-sm" variant="ghost"
              className="absolute bottom-1 right-1 size-6 rounded-md" disabled={staging || submitting || streaming}
              label={`Upload a private copy of ${attachment.name} for access across devices`}
              onClick={() => void makeOriginalAvailable(attachment)}>
              <CloudUpload className="size-3.5" />
            </IconAction>}
            <IconAction type="button" size="icon-sm" variant="ghost" className="absolute right-1 top-1 size-6 rounded-md" disabled={staging || submitting} label={`Remove ${attachment.name}`} onClick={() => removeAttachment(attachment.id)}>
              <X className="size-3.5" />
            </IconAction>
          </div>;
        })}
      </div>
    </div>
  ) : null;

  const mobileVoiceIdle = !value.trim() && !pendingAttachments.length && !pendingAnnotations.length && !pendingCapabilities.length && !streaming;
  const sendControl = (
    <span className="as-composer-send-wrap" data-mobile-voice-idle={mobileVoiceIdle}><button type="button" className="as-composer-mobile-voice" aria-label="Start voice" onClick={() => setVoiceOpen(true)}><AudioLines size={20}/></button><button type="button" className="as-composer-voice-quick" onClick={() => setVoiceOpen(true)}>Start voice</button><IconAction
      type="button"
      size="icon-sm"
      label={streaming ? "Queue follow-up" : "Send"}
      data-composer-send=""
      className="rounded-full border-0 shadow-none hover:bg-[var(--composer-control-hover)] disabled:opacity-100"
      disabled={staging || submitting || (streaming && (!!onSubmit || pendingAttachments.length > 0 || pendingCapabilities.length > 0)) || (!value.trim() && pendingAttachments.length === 0 && pendingAnnotations.length === 0 && pendingCapabilities.length === 0)}
      onClick={submitWithAttachments}
    >
      <ArrowUp className="size-4" />
    </IconAction></span>
  );

  const cancelControl = (
    <IconAction
      type="button"
      size="icon-sm"
      variant="secondary"
      label="Stop"
      data-composer-stop=""
      className="rounded-full border-0 shadow-none disabled:opacity-100"
      onClick={cancel}
    >
      <Square className="size-3 fill-current" />
    </IconAction>
  );

  return (
    <div className="agentsam-composer-shell w-full min-w-0 px-[clamp(.4rem,1.2cqi,1rem)] pb-[max(.75rem,env(safe-area-inset-bottom))]" data-qa-region="work-composer" data-composer-variant={codeMode ? "code" : workMode ? "work" : "chat"}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => {
        const files = Array.from(event.dataTransfer.files);
        if (!files.length) return;
        event.preventDefault();
        event.stopPropagation();
        void onFiles(files);
      }}>
      <input
        ref={fileRef}
        type="file"
        className="hidden"
        suppressHydrationWarning
        multiple
        onChange={(event) => {
          void onFiles(event.target.files);
          event.target.value = "";
        }}
      />
      {<>
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={event=>{void onFiles(event.target.files);event.target.value="";}} />
        <input ref={photosRef} type="file" accept="image/*" multiple className="hidden" onChange={event=>{void onFiles(event.target.files);event.target.value="";}} />
      </>}
      {!contextual && goal ? (
        <GoalStatusStrip
          className="mx-auto mb-2 w-full max-w-6xl rounded-xl bg-card/70 px-3 py-2 text-foreground shadow-hairline backdrop-blur"
          icon={<Target className="size-3.5 text-accent" />}
          label={goal.status === "paused" ? "Goal paused" : "Pursuing goal"}
          title={goal.title}
          preview={goal.preview}
          elapsed={formatElapsed(Math.max(0, now - goal.startedAt))}
          actions={
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" size="icon-sm" variant="ghost" className="size-7" aria-label="Clear goal" onClick={() => clearGoal(targetId)}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Clear goal</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" size="icon-sm" variant="ghost" className="size-7" aria-label={goal.status === "paused" ? "Resume goal" : "Pause goal"} onClick={() => toggleGoalPaused(targetId)}>
                    {goal.status === "paused" ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>{goal.status === "paused" ? "Resume goal" : "Pause goal"}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" size="icon-sm" variant="ghost" className="size-7" aria-label="Edit goal" onClick={() => openSideTab("goal", { title: "Edit goal", parentChatId: targetId, ephemeral: false })}>
                    <Maximize2 className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Edit goal</TooltipContent>
              </Tooltip>
            </>
          }
        />
      ) : null}
      {!contextual && targetQueue.length ? (
        <div className="mx-auto mb-2 flex w-full max-w-6xl flex-col gap-1.5" role="list" aria-label="Queued follow-ups">
          {targetQueue.map((item) => (
            <div key={item.id} role="listitem" data-composer-queued="" className="flex min-w-0 items-center gap-2 rounded-full border border-border/60 bg-card/50 px-3 py-1.5 text-xs text-muted-foreground opacity-70">
              <span className="min-w-0 flex-1 truncate">{item.text}</span>
              <span className="shrink-0 text-[10px] uppercase tracking-wide">Queued</span>
              <IconAction type="button" size="icon-sm" label="Remove queued message" className="size-6 shrink-0 rounded-full" onClick={() => removeFollowup(item.id)}><X className="size-3.5" /></IconAction>
            </div>
          ))}
          {!streaming ? <button type="button" onClick={() => resumeFollowups(targetId)}>{queuePaused ? "Resume queued follow-ups" : "Send next queued follow-up"}</button> : null}
        </div>
      ) : null}
      {!contextual && workMode && !codeMode && !showWorkShortcuts && targetKind === 'chat' ? <button type="button" className="agentsam-mobile-workspace-pill" onClick={openProject}><FolderOpen size={20}/><span>{activeProjectName ?? 'Choose workspace'}</span></button> : null}
      <PluginPicker targetChatId={targetKind === "chat" ? targetId : undefined} value={value} onChange={(next) => setDraft(targetId, next)} onAttach={() => void pickFilesInPlace()}
        onLibrary={() => setLibraryOpen(true)}
        onCapabilitySelect={onSubmit?undefined:reference=>{const current=useWorkStore.getState().pendingComposerCapabilities[targetId]??[];if(current.length>=MAX_COMPOSER_CAPABILITIES&&!current.some(item=>item.id===reference.id)){toast.error('Up to '+MAX_COMPOSER_CAPABILITIES+' capabilities per message.');return;}addCapability(targetId,reference);if(reference.kind!=='skill'&&(runMode==='ask'||runMode==='plan'))toast.message('Switch to Agent mode to execute connected tools.',{action:{label:'Agent mode',onClick:()=>setRunMode(targetId,'agent')}});}}
        onImage={() => setImageMode(true)}
        onWebSearch={webSearch}
        onProject={targetKind === 'chat' ? openProject : undefined}
        activeMode={runMode}
        onModeChange={mode => setRunMode(targetId,mode)}
        codeMode={codeMode}
        onCamera={()=>cameraRef.current?.click()}
        onPhotos={()=>photosRef.current?.click()}
        onGoal={codeMode ? ()=>openSideTab("goal",{title:"Pursue goal",parentChatId:targetId,ephemeral:false}) : undefined}
        contextLabel={contextLabel}>{({ trigger, onKeyDown, onSelect, openPlugins }) => <>
        <AgentComposer
        value={value}
        runMode={runMode}
        onChange={(next) => setDraft(targetId, next)}
        onSend={submitWithAttachments}
        onCancel={cancel}
        streaming={streaming}
        queueWhileStreaming={!onSubmit && !pendingAttachments.length && !pendingCapabilities.length}
        hasPendingContent={pendingAnnotations.length > 0 || pendingAttachments.length > 0 || pendingCapabilities.length > 0}
        placeholder={imageMode ? 'Describe the image to create…' : streaming && !onSubmit ? 'Follow up' : artifactContext ? "Ask about these slides…" : targetKind === "side" || codeMode ? placeholder : !workMode ? "Ask AgentSam" : RUN_MODE_PLACEHOLDERS[runMode]}
        toolbarStart={<>{trigger}{codeMode && <CodeApprovalMenu sessionId={targetId}/>}{imageMode ? <button type="button" className="as-work-mode-indicator" onClick={() => setImageMode(false)} title="Leave image creation mode"><ImagePlus size={14}/> Image creation <X size={13}/></button> : null}</>}
        toolbarEnd={<><ModelSelect workStyle gauge /><IconAction type="button" size="icon-sm" variant="ghost" className="as-composer-dictate rounded-full" data-listening={dictating} label={dictating ? 'Stop dictation' : 'Dictate'} onClick={beginDictation}><Mic size={17}/></IconAction></>}
        attachmentPreview={attachmentPreview}
        inputLeading={creationSkillChip}
        onFilesDrop={async files => { await onFiles(files); }}
        dropHint="Drop files to attach"
        sendControl={sendControl}
        cancelControl={cancelControl}
        containerClassName={cn('agentsam-composer-surface mx-auto flex w-full min-w-0 max-w-6xl flex-col rounded-2xl bg-card p-2 pl-3 shadow-hairline', contextual && 'as-image-context-composer', workMode && 'as-work-composer-surface', codeMode && 'as-code-composer-surface', artifactContext && 'as-artifact-composer', (value.trim() || creationSkill || pendingAttachments.length || pendingAnnotations.length || pendingCapabilities.length) && 'has-draft')}
        inputClassName={cn(
          "flex min-h-[44px] max-h-52 w-full resize-none rounded-lg bg-transparent px-1 py-2.5 text-sm text-foreground placeholder:text-muted-foreground",
          "focus:outline-none focus-visible:outline-none focus-visible:shadow-none disabled:cursor-not-allowed disabled:opacity-40",
        )}
        toolbarClassName="agentsam-composer-actions flex min-w-0 w-full items-center gap-1 pt-1"
        textareaProps={{
          onKeyDown,
          onSelect: (event) => onSelect(event.currentTarget.selectionStart),
          onInput: (event) => onSelect(event.currentTarget.selectionStart),
          suppressHydrationWarning: true,
          onPaste: (event) => {
            const pastedFiles = Array.from(event.clipboardData.files);
            if (!pastedFiles.length) {
              for (const item of Array.from(event.clipboardData.items)) {
                if (item.kind !== 'file') continue;
                const file = item.getAsFile();
                if (file) pastedFiles.push(file);
              }
            }
            if (!pastedFiles.length) return;
            const input = event.currentTarget;
            const pastedText = event.clipboardData.getData('text/plain');
            event.preventDefault();
            if (pastedText) {
              const start = input.selectionStart;
              const end = input.selectionEnd;
              const nextValue = input.value.slice(0, start) + pastedText + input.value.slice(end);
              setDraft(targetId, nextValue);
              window.requestAnimationFrame(() => input.setSelectionRange(start + pastedText.length, start + pastedText.length));
            }
            void onFiles(pastedFiles);
          },
        }}
      />
        {!contextual && workMode && showWorkShortcuts && <div className="as-work-shortcuts" role="group" aria-label="Work context and attachments">
          <div className="as-work-shortcuts-primary">
            <button type="button" onClick={openProject} title="Choose project" aria-label={activeProjectName ? `Project: ${activeProjectName}` : "Choose project"}><FolderOpen size={17} aria-hidden="true"/><span className="as-work-shortcut-label">{activeProjectName ?? "Choose project"}</span></button>
            <button type="button" onClick={()=>void pickFilesInPlace()} title="Files" aria-label="Files"><Paperclip size={17} aria-hidden="true"/><span className="as-work-shortcut-label">Files</span></button>
            <button type="button" onClick={openPlugins} title="Plugins" aria-label="Plugins"><Plug size={17} aria-hidden="true"/><span className="as-work-shortcut-label">Plugins</span></button>
          </div>
          {!isPackagedDesktop() ? <button type="button" className="as-work-open-desktop" onClick={openDesktopApp} title="Continue this workspace in the native AgentSam application">
            <Monitor size={16} aria-hidden="true"/><span className="as-work-shortcut-label">Open native app</span>
          </button> : null}
        </div>}
        {!contextual && targetKind === 'chat' ? <ProjectPicker chatId={targetId} showTrigger={false} /> : null}
      </>}</PluginPicker>
      <ComposerLibraryPicker open={libraryOpen} onClose={() => setLibraryOpen(false)} onAttach={onFiles} />
      <VoiceSession open={voiceOpen} onClose={() => setVoiceOpen(false)} targetId={targetId} targetKind={targetKind} onSubmit={async (text) => {
        const submittedAttachments=[...pendingAttachments];
        if((streaming||isOffline())&&(submittedAttachments.length||pendingCapabilities.length))throw new Error('Wait until the conversation is online and idle before sending attached context.');
        const submittedIds=new Set(submittedAttachments.map((attachment)=>attachment.id));
        const attachments=submittedAttachments.map(({previewUrl:_previewUrl,...ref})=>ref);
        if(onSubmit){
          const images=await resolveChatImages(attachments,user?.accountId||user?.id||'');
          await onSubmit({text,attachments,images});
          for(const attachment of submittedAttachments)if(attachment.previewUrl)URL.revokeObjectURL(attachment.previewUrl);
          setPendingAttachments((current)=>current.filter((attachment)=>!submittedIds.has(attachment.id)));
        }else{
          await send(targetId,targetKind,text,{accountId:user?.accountId||user?.id||'',attachments,capabilities:pendingCapabilities});
        }
      }} />
    </div>
  );
}
