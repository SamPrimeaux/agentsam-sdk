import { useMemo, useState } from 'react';
import { ArrowRight, Check, Compass, Image as ImageIcon, Leaf, Moon, Plus, Sparkles, WandSparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import { useWorkStore } from '@/lib/work/store';
import { useCompanionSettings } from './CompanionContext';
import { COMPANION_COMMISSIONING, COMPANION_COSTUME_PACKS, COMPANION_DUO_DYNAMICS, COMPANION_HABITATS, COMPANION_MILESTONE_UNLOCKS } from './companion-ecosystem';
import { emitCompanionHandoff } from './companion-events';
import { CompanionScenesPanel } from './CompanionScenesPanel';
import { CompanionAnimationExtensions } from './CompanionAnimationExtensions';
import {
  COMPANION_STATE_LABELS,
  INNERANIMAL_COMPANIONS,
  companionStateAsset,
  resolveCompanion,
  type CompanionProfile,
  type CompanionState,
  type CustomCompanion,
} from './companions';

type CompanionView = 'library' | 'animations' | 'scenes' | 'habitats' | 'create';
type CompanionDraft = Omit<CustomCompanion, 'id' | 'imageUrl'> & { imageUrl: string };

const emptyDraft: CompanionDraft = {
  name: '', animal: '', role: '', description: '', personality: '',
  visualNotes: '', signatureAction: '', imageUrl: '', stateAssets: {}, animations: [], brandName: '', commissioningMode: 'personal',
};

function openWorkWithBrief(companion: CustomCompanion | CompanionProfile) {
  const custom = 'stateAssets' in companion ? companion : ('custom' in companion ? companion.custom || null : null);
  const name = custom?.name || companion.name;
  const animal = custom?.animal || companion.animal;
  const role = custom?.role || companion.role;
  const description = custom?.description || companion.description;
  const personality = custom?.personality || ('personality' in companion && Array.isArray(companion.personality) ? companion.personality.join(', ') : '') || '';
  const visualNotes = custom?.visualNotes || ('visualIdentity' in companion && companion.visualIdentity ? Object.values(companion.visualIdentity).join('; ') : '') || '';
  const signatureAction = custom?.signatureAction || ('signatureAction' in companion ? companion.signatureAction : '') || '';
  const brandName = custom?.brandName || '';
  const commissioningMode = custom?.commissioningMode || 'personal';
  const prompt = [
    `Create or continue the InnerAnimal companion package for ${name}, a ${animal}.`,
    `Role: ${role}.`,
    `Character brief: ${description}`,
    personality ? `Personality: ${personality}` : '',
    visualNotes ? `Visual direction: ${visualNotes}` : '',
    signatureAction ? `Signature action: ${signatureAction}` : '',
    commissioningMode === 'agency' ? `Agency / B2B commission for: ${brandName || 'Brand name to be confirmed'}. Include brand-aligned identity, icon/avatar/portrait exports, ten starter actions and any requested custom states, transparent frame atlases, APNG runtime assets, a manifest, previews, and usage/licensing notes.` : '',
    'Use the existing InnerAnimal v0.1 package contract: transparent 256×256 character frames, idle/blinking/thinking/working/waiting/attention/success/error/communicating/resting/signature states, APNG exports, animation metadata, atlas, contact sheet and previews.',
    'Place the runtime APNGs under assets/brand/inneranimal-companions/v1/custom/<slug>/animations/<slug>-<state>.png. Keep every frame and state independently reviewable, and return the exact /brand/inneranimal-companions/v1/custom/<slug>/animations/<slug>-<state>.png paths so they can be registered in the companion profile.',
    'Preserve original source art, do not overwrite or silently replace an existing character package, and present the finished character for visual approval before calling it production-ready.',
  ].filter(Boolean).join('\n');
  const store = useWorkStore.getState();
  const chatId = store.startChat();
  store.setDraft(chatId, prompt);
  window.dispatchEvent(new CustomEvent('agentsam:navigate', { detail: { to: '/admin/agentsam' } }));
}

function Portrait({ companion, large = false }: { companion: CompanionProfile; large?: boolean }) {
  const src = companion.portraitUrl || companion.avatarUrl || companion.states.idle;
  return <div className={large
    ? 'flex size-[188px] items-center justify-center overflow-hidden rounded-[28px] bg-[#071b20]/80 sm:size-[216px]'
    : 'flex size-[92px] items-center justify-center overflow-hidden rounded-2xl bg-[#071b20]/80'}>
    {src ? <img src={src} alt={`${companion.name}, ${companion.animal}`} className="h-full w-full object-contain" draggable={false} /> :
      <div className="flex flex-col items-center gap-2 text-cyan-100/65"><ImageIcon className={large ? 'size-9' : 'size-6'} /><span className="px-2 text-center text-[10px]">{companion.artworkStatus === 'generated-awaiting-ingest' ? 'Artwork ready to import' : 'Artwork pending'}</span></div>}
  </div>;
}

function Preview({ companion, state, srcOverride }: { companion: CompanionProfile; state: string; srcOverride?: string | null }) {
  const src = srcOverride || companionStateAsset(companion, state as CompanionState);
  return <div className="flex min-h-[260px] items-center justify-center overflow-hidden rounded-2xl border border-border/70 bg-[#071b20]/70 p-5">
    {src ? <img src={src} alt={`${companion.name} · ${state}`} className="max-h-[260px] max-w-full object-contain" draggable={false} /> :
      <div className="flex flex-col items-center gap-3 text-center text-muted-foreground"><ImageIcon className="size-8" /><p className="max-w-xs text-xs">Add a portrait or build the character artwork and animation package in Work.</p></div>}
  </div>;
}

export function InnerAnimalCompanionsPage({onBack}:{onBack?:()=>void}={}) {
  const { settings, activeCompanion, loading, saving, error, refresh, save } = useCompanionSettings();
  const [view, setView] = useState<CompanionView>('library');
  const [previewState, setPreviewState] = useState<string>('idle');
  const [draft, setDraft] = useState<CompanionDraft>(emptyDraft);
  const [editingCompanionId, setEditingCompanionId] = useState<string | null>(null);
  const [formError, setFormError] = useState('');
  const [creating, setCreating] = useState(false);
  const [newAnimationId, setNewAnimationId] = useState('');
  const allCompanions = useMemo(() => [
    ...INNERANIMAL_COMPANIONS,
    ...settings.customCompanions.map((item) => resolveCompanion(item.id, settings.customCompanions)),
  ], [settings.customCompanions]);
  const coreStateIds = new Set(COMPANION_STATE_LABELS.map((state) => state.id));
  const previewStates = activeCompanion.galleryStates?.length
    ? activeCompanion.galleryStates
    : [
      ...COMPANION_STATE_LABELS.map((state) => ({ ...state, src: companionStateAsset(activeCompanion, state.id) || '' })),
      ...(activeCompanion.custom?.animations || []).map((item) => ({
        id: item.id, label: item.label, description: item.description || 'Custom animation',
        src: item.src || activeCompanion.states[item.id] || '',
        fps: item.fps, frames: item.frames, loop: item.loop,
      })),
      ...Object.entries(activeCompanion.states)
        .filter(([id]) => !coreStateIds.has(id) && !activeCompanion.custom?.animations?.some((item) => item.id === id))
        .map(([id, src]) => ({
          id, label: id.replace(/-/g, ' '), description: 'Custom animation state',
          src: src || '',
        })),
    ];
  const draftAnimationStates = [
    ...COMPANION_STATE_LABELS,
    ...(draft.animations || []).filter((item) => !coreStateIds.has(item.id))
      .map((item) => ({ id: item.id, label: item.label, description: item.description })),
    ...Object.keys(draft.stateAssets)
      .filter((id) => !coreStateIds.has(id) && !draft.animations?.some((item) => item.id === id))
      .map((id) => ({ id, label: id.replace(/-/g, ' '), description: 'Custom animation state' })),
  ];
  const selectedPreviewState = previewStates.find((state) => state.id === previewState) || previewStates[0];

  async function choose(companionId: string) {
    const candidate = resolveCompanion(companionId, settings.customCompanions);
    if (loading || error || !candidate.selectable || companionId === settings.activeId || saving) return;
    try {
      await save({ ...settings, activeId: companionId, ...(settings.secondaryId === companionId ? { secondaryId: null, desktopBuddyEnabled: false } : {}) });
      if (settings.activeId === 'geaux' && companionId === 'bella') {
        emitCompanionHandoff({ fromId: 'geaux', toId: 'bella', context: 'strategy-to-execution' });
      }
      setPreviewState('idle');
      toast.success(`${candidate.name} is now your Work companion.`);
    } catch { toast.error('The companion selection could not be saved.'); }
  }

  function editCompanion(companion: CustomCompanion) {
    setNewAnimationId('');
    setEditingCompanionId(companion.id);
    setDraft({ ...companion, imageUrl: companion.imageUrl || '', stateAssets: companion.stateAssets || {}, animations: companion.animations || [] });
    setFormError('');
    setView('create');
  }

  function addAnimationState() {
    const id = newAnimationId.trim().toLowerCase().replace(/\s+/g, '-');
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id) || id.length > 64) {
      setFormError('Use a short animation name with letters, numbers and hyphens.');
      return;
    }
    if (Object.prototype.hasOwnProperty.call(draft.stateAssets, id) || draft.animations?.some((item) => item.id === id) || coreStateIds.has(id) ||
        ['constructor', 'prototype', 'tostring'].includes(id)) {
      setFormError('This animation name is already in use. Choose another name.');
      return;
    }
    setDraft((current) => ({
      ...current,
      stateAssets: { ...current.stateAssets, [id]: '' },
      animations: [...(current.animations || []), {
        id, label: id.replace(/-/g, ' '), description: '', src: null,
        fps: 6, frames: 1, loop: true, kind: 'apng' as const,
      }],
    }));
    setNewAnimationId('');
    setFormError('');
  }

  async function createCompanion(buildInWork: boolean) {
    if (loading || error || creating || saving) return;
    setFormError('');
    const name = draft.name.trim();
    const animal = draft.animal.trim();
    const role = draft.role.trim();
    const description = draft.description.trim();
    if (!name || !animal || !role || !description) {
      setFormError('Name, animal, role and character brief are required.');
      return;
    }
    const validAssetUrl = (value: string) => !value || /^https:\/\//i.test(value) || (/^\/(?!\/)(?!.*\.\.)[a-zA-Z0-9_./-]+$/.test(value));
    if (!validAssetUrl(draft.imageUrl.trim()) || Object.values(draft.stateAssets).some((url) => !validAssetUrl(url.trim()))) {
      setFormError('Use HTTPS image URLs or safe local /brand asset paths.');
      return;
    }
    const companion: CustomCompanion = {
      id: editingCompanionId || `custom_${crypto.randomUUID()}`,
      name, animal, role, description,
      personality: draft.personality.trim(),
      visualNotes: draft.visualNotes.trim(),
      signatureAction: draft.signatureAction.trim(),
      imageUrl: draft.imageUrl.trim() || null,
      brandName: draft.brandName?.trim() || '',
      commissioningMode: draft.commissioningMode || 'personal',
      stateAssets: Object.fromEntries(Object.entries(draft.stateAssets).map(([state, url]) => [state, url.trim()]).filter(([, url]) => url)),
      animations: (draft.animations || []).map((item) => ({
        ...item, src: draft.stateAssets[item.id]?.trim() || null,
      })),
    };
    setCreating(true);
    try {
      await save({
        ...settings,
        activeId: companion.id,
        customCompanions: editingCompanionId
          ? settings.customCompanions.map((item) => item.id === editingCompanionId ? companion : item)
          : [...settings.customCompanions, companion],
      });
      setDraft(emptyDraft);
      setEditingCompanionId(null);
      setView('library');
      setPreviewState('idle');
      toast.success(editingCompanionId ? `${companion.name} was updated.` : `${companion.name} was added to your companion library.`);
      if (buildInWork) openWorkWithBrief(companion);
    } catch (caught) {
      setFormError(caught instanceof Error ? caught.message : 'The companion brief could not be saved.');
    } finally { setCreating(false); }
  }

  async function saveBuddySettings(secondaryId: string, enabled: boolean) {
    if (saving || loading || error) return;
    try {
      await save({ ...settings, secondaryId: secondaryId || null, desktopBuddyEnabled: Boolean(secondaryId) && enabled });
      toast.success(secondaryId ? 'Desktop status companion updated.' : 'Desktop status companion disabled.');
    } catch { toast.error('The desktop companion setting could not be saved.'); }
  }

  function startAgencyBrief() {
    setEditingCompanionId(null);
    setDraft({ ...emptyDraft, commissioningMode: 'agency' });
    setFormError('');
    setView('create');
  }

  const tabs: Array<{ id: CompanionView; label: string }> = [
    { id: 'library', label: 'Library' },
    { id: 'animations', label: 'Animations' },
    { id: 'scenes', label: 'Scenes' },
    { id: 'habitats', label: 'Habitats & packs' },
    { id: 'create', label: 'Create a companion' },
  ];

  return <div className="space-y-5 pb-8">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-[10px] font-semibold uppercase tracking-[.18em] text-cyan-300/75">InnerAnimal · First-party plugin</p>
        <h2 className="mt-1 text-xl font-semibold tracking-tight">Companion Studio</h2>
        <p className="mt-1 max-w-2xl text-[11px] leading-5 text-muted-foreground">Create character briefs, review the original animated family, and choose who joins you in AgentSam Work.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onBack ? <button type="button" onClick={onBack} className="inline-flex h-9 items-center rounded-lg border border-border px-3 text-[11px] font-medium text-muted-foreground hover:bg-muted">Back to Subagents</button> : null}
        <button type="button" onClick={() => { window.location.href = '/onboarding/companion'; }} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-[11px] font-medium text-muted-foreground hover:bg-muted">
          <Compass className="size-3.5" /> Discover your InnerAnimal
        </button>
        <button type="button" onClick={() => { setEditingCompanionId(null); setDraft(emptyDraft); setFormError(''); setView('create'); }} disabled={loading || Boolean(error) || saving} className="inline-flex h-9 items-center gap-2 rounded-lg border border-cyan-400/30 bg-cyan-400/10 px-3 text-[11px] font-medium text-cyan-100 hover:bg-cyan-400/15 disabled:opacity-50">
          <Plus className="size-3.5" /> Create companion
        </button>
      </div>
    </header>

    {error ? <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-100/90"><span>Saved companion settings could not be loaded: {error}. Changes are paused to protect your existing selections.</span><button type="button" onClick={() => void refresh()} className="rounded-md border border-amber-300/25 px-2.5 py-1.5 hover:bg-amber-300/10">Retry</button></div> : null}

    <div className="flex flex-wrap gap-1 border-b border-border/70 pb-2" role="tablist" aria-label="Companion studio views">
      {tabs.map((tab) => <button key={tab.id} type="button" role="tab" aria-selected={view === tab.id}
        onClick={() => setView(tab.id)} className={`rounded-md px-3 py-2 text-[11px] font-medium transition-colors ${view === tab.id ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'}`}>
        {tab.label}
      </button>)}
    </div>

    {view === 'create' ? <section className="rounded-2xl border border-border/70 bg-card/50 p-4 sm:p-5">
      <div className="mb-4 flex items-start gap-3">
        <div className="grid size-10 shrink-0 place-items-center rounded-xl border border-cyan-400/20 bg-cyan-400/10 text-cyan-100"><WandSparkles className="size-5" /></div>
        <div><h3 className="text-sm font-semibold">{editingCompanionId ? 'Edit companion brief' : 'Create a new companion brief'}</h3><p className="mt-1 text-[11px] leading-5 text-muted-foreground">Define the character here, then hand the brief to AgentSam to build its artwork, animation states and package. Agency briefs also carry the brand name into the commissioned asset specification.</p></div>
      </div>
      <form className="grid gap-3 md:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void createCompanion(false); }}>
        <label className="block"><span className="mb-1.5 block text-[10px] font-medium">Character name *</span><input value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} maxLength={48} required placeholder="e.g. Finch" className="h-9 w-full rounded-lg border border-border bg-background/60 px-3 text-xs outline-none focus:border-cyan-400/50" /></label>
        <label className="block"><span className="mb-1.5 block text-[10px] font-medium">Animal / species *</span><input value={draft.animal} onChange={(event) => setDraft((current) => ({ ...current, animal: event.target.value }))} maxLength={48} required placeholder="e.g. Red panda" className="h-9 w-full rounded-lg border border-border bg-background/60 px-3 text-xs outline-none focus:border-cyan-400/50" /></label>
        <label className="block md:col-span-2"><span className="mb-1.5 block text-[10px] font-medium">Role *</span><input value={draft.role} onChange={(event) => setDraft((current) => ({ ...current, role: event.target.value }))} maxLength={80} required placeholder="What does this companion help with?" className="h-9 w-full rounded-lg border border-border bg-background/60 px-3 text-xs outline-none focus:border-cyan-400/50" /></label>
        <label className="block md:col-span-2"><span className="mb-1.5 block text-[10px] font-medium">Character brief *</span><textarea value={draft.description} onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))} maxLength={280} required rows={2} placeholder="Describe their character, purpose and personality." className="w-full resize-y rounded-lg border border-border bg-background/60 px-3 py-2 text-xs leading-5 outline-none focus:border-cyan-400/50" /></label>
        <label className="block"><span className="mb-1.5 block text-[10px] font-medium">Personality</span><input value={draft.personality} onChange={(event) => setDraft((current) => ({ ...current, personality: event.target.value }))} maxLength={180} placeholder="Curious, patient, inventive…" className="h-9 w-full rounded-lg border border-border bg-background/60 px-3 text-xs outline-none focus:border-cyan-400/50" /></label>
        <label className="block"><span className="mb-1.5 block text-[10px] font-medium">Signature action</span><input value={draft.signatureAction} onChange={(event) => setDraft((current) => ({ ...current, signatureAction: event.target.value }))} maxLength={180} placeholder="A recognizable gesture or interaction" className="h-9 w-full rounded-lg border border-border bg-background/60 px-3 text-xs outline-none focus:border-cyan-400/50" /></label>
        <label className="block md:col-span-2"><span className="mb-1.5 block text-[10px] font-medium">Visual direction</span><textarea value={draft.visualNotes} onChange={(event) => setDraft((current) => ({ ...current, visualNotes: event.target.value }))} maxLength={400} rows={2} placeholder="Colors, silhouette, materials, expression and props." className="w-full resize-y rounded-lg border border-border bg-background/60 px-3 py-2 text-xs leading-5 outline-none focus:border-cyan-400/50" /></label>
        <label className="block"><span className="mb-1.5 block text-[10px] font-medium">Commission type</span><select value={draft.commissioningMode || 'personal'} onChange={(event) => setDraft((current) => ({ ...current, commissioningMode: event.target.value === 'agency' ? 'agency' : 'personal' }))} className="h-9 w-full rounded-lg border border-border bg-background/60 px-3 text-xs"><option value="personal">Personal / team companion</option><option value="agency">Agency / B2B brand mascot</option></select></label>
        <label className="block"><span className="mb-1.5 block text-[10px] font-medium">Brand / agency name (optional)</span><input value={draft.brandName || ''} onChange={(event) => setDraft((current) => ({ ...current, brandName: event.target.value }))} maxLength={80} placeholder="Brand or client name" className="h-9 w-full rounded-lg border border-border bg-background/60 px-3 text-xs outline-none focus:border-cyan-400/50" /></label>
        <label className="block md:col-span-2"><span className="mb-1.5 block text-[10px] font-medium">Portrait image URL (optional)</span><input value={draft.imageUrl} onChange={(event) => setDraft((current) => ({ ...current, imageUrl: event.target.value }))} placeholder="/brand/... or https://…" className="h-9 w-full rounded-lg border border-border bg-background/60 px-3 text-xs outline-none focus:border-cyan-400/50" /></label>
        <details open={Boolean(editingCompanionId)} className="rounded-xl border border-border/70 bg-background/30 p-3 md:col-span-2">
          <summary className="cursor-pointer text-[11px] font-medium">Animations <span className="font-normal text-muted-foreground">· ten starter actions, plus your own</span></summary>
          <p className="mt-2 text-[10px] leading-4 text-muted-foreground">Paste the public path for each transparent APNG. Any missing state falls back to the idle animation or portrait.</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {draftAnimationStates.map((state) => <div key={state.id} className="min-w-0">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-[10px] capitalize text-muted-foreground">{state.label}</span>
                {!coreStateIds.has(state.id) ? <button type="button" className="inline-flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground" onClick={() => setDraft((current) => {
                  const next = { ...current.stateAssets }; delete next[state.id];
                  return { ...current, stateAssets: next, animations: current.animations?.filter((item) => item.id !== state.id) };
                })}><X className="size-3" /> Remove</button> : null}
              </div>
              <input aria-label={state.label + ' animation asset'} value={draft.stateAssets[state.id] || ''} onChange={(event) => setDraft((current) => ({ ...current, stateAssets: { ...current.stateAssets, [state.id]: event.target.value } }))} placeholder={'/brand/.../' + state.id + '.png'} className="h-8 w-full rounded-md border border-border bg-background/60 px-2 text-[10px] outline-none focus:border-primary/50" />
              {!coreStateIds.has(state.id) && draft.animations?.some((item) => item.id === state.id) ? <div className="mt-2 grid grid-cols-2 gap-2 text-[10px]">
                <label className="block text-muted-foreground">FPS
                  <input type="number" min={1} max={60} value={draft.animations?.find((item) => item.id === state.id)?.fps || 6}
                    onChange={(event) => setDraft((current) => ({ ...current, animations: current.animations?.map((item) => item.id === state.id ? { ...item, fps: Number(event.target.value) } : item) }))}
                    className="mt-1 h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground" />
                </label>
                <label className="block text-muted-foreground">Frames
                  <input type="number" min={1} max={10000} value={draft.animations?.find((item) => item.id === state.id)?.frames || 1}
                    onChange={(event) => setDraft((current) => ({ ...current, animations: current.animations?.map((item) => item.id === state.id ? { ...item, frames: Number(event.target.value) } : item) }))}
                    className="mt-1 h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground" />
                </label>
                <label className="col-span-2 flex items-center gap-2 text-muted-foreground"><input type="checkbox" checked={draft.animations?.find((item) => item.id === state.id)?.loop ?? true}
                  onChange={(event) => setDraft((current) => ({ ...current, animations: current.animations?.map((item) => item.id === state.id ? { ...item, loop: event.target.checked } : item) }))} />
                  Loop animation
                </label>
              </div> : null}
            </div>)}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input aria-label="New animation name" value={newAnimationId} onChange={(event) => setNewAnimationId(event.target.value)} maxLength={64} placeholder="New action, e.g. celebrating" className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-background/60 px-3 text-xs outline-none focus:border-primary/50" />
            <button type="button" onClick={addAnimationState} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-medium hover:bg-muted"><Plus className="size-3.5" /> Add animation</button>
          </div>
        </details>
        {formError ? <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2 text-[11px] text-red-200 md:col-span-2">{formError}</p> : null}
        <div className="flex flex-wrap justify-end gap-2 border-t border-border/70 pt-4 md:col-span-2">
          <button type="button" onClick={() => { setDraft(emptyDraft); setEditingCompanionId(null); setFormError(''); setView('library'); }} className="h-9 rounded-lg border border-border px-3 text-[11px] text-muted-foreground hover:bg-muted">Cancel</button>
          <button type="submit" disabled={creating || saving || loading || Boolean(error)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-[11px] font-medium hover:bg-muted disabled:opacity-50">{creating ? 'Saving…' : editingCompanionId ? 'Save changes' : 'Save brief'}</button>
          <button type="button" disabled={creating || saving || loading || Boolean(error)} onClick={() => void createCompanion(true)} className="inline-flex h-9 items-center gap-2 rounded-lg bg-foreground px-3 text-[11px] font-semibold text-background hover:opacity-90 disabled:opacity-50">
            <WandSparkles className="size-3.5" /> Save & build in Work
          </button>
        </div>
      </form>
    </section> : null}

    {view === 'library' ? <>
      <section className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(240px,.62fr)]">
        <div className="overflow-hidden rounded-2xl border border-cyan-400/20 bg-gradient-to-br from-cyan-400/[.08] via-card/80 to-card">
          <div className="grid min-h-[248px] items-center gap-3 p-4 sm:grid-cols-[220px_minmax(0,1fr)] sm:p-5">
            <div className="flex justify-center"><Preview companion={activeCompanion} state="idle" /></div>
            <div className="min-w-0 py-2">
              <p className="text-[9px] font-semibold uppercase tracking-[.18em] text-cyan-200/70">Active Work companion</p>
              <h3 className="mt-2 text-xl font-semibold tracking-tight">{activeCompanion.name}</h3>
              <p className="mt-1 text-[11px] text-cyan-100/70">{activeCompanion.animal} · {activeCompanion.role}</p>
              <p className="mt-3 max-w-xl text-[11px] leading-5 text-muted-foreground">{activeCompanion.description}</p>
              {activeCompanion.personality?.length ? <div className="mt-3 flex flex-wrap gap-1.5">{activeCompanion.personality.map((trait) => <span key={trait} className="rounded-full border border-cyan-300/15 bg-cyan-300/[.06] px-2 py-1 text-[9px] capitalize text-cyan-100/80">{trait}</span>)}</div> : null}
              {activeCompanion.signatureAction ? <p className="mt-3 text-[10px] text-muted-foreground"><span className="font-semibold text-cyan-100/80">Signature:</span> {activeCompanion.signatureAction}</p> : null}
              {activeCompanion.visualIdentity ? <p className="mt-2 text-[10px] leading-4 text-muted-foreground/80">{activeCompanion.visualIdentity.coat} · {activeCompanion.visualIdentity.eyes} · {activeCompanion.visualIdentity.markings}</p> : null}
              <div className="mt-4 flex flex-wrap gap-2">
                <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-emerald-400/20 bg-emerald-400/10 px-2.5 text-[9px] text-emerald-200"><Check className="size-3" /> Selected for Work</span>
                <button type="button" onClick={() => setView('animations')} className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-[9px] text-muted-foreground hover:bg-muted">Preview animations <ArrowRight className="size-3" /></button>
                {activeCompanion.custom ? <>
                  <button type="button" onClick={() => editCompanion(activeCompanion.custom!)} className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-2.5 text-[9px] text-muted-foreground hover:bg-muted">Edit profile</button>
                  <button type="button" onClick={() => openWorkWithBrief(activeCompanion)} className="inline-flex h-7 items-center gap-1.5 rounded-full border border-cyan-400/30 px-2.5 text-[9px] text-cyan-100 hover:bg-cyan-400/10">Build artwork in Work</button>
                </> : null}
              </div>
            </div>
          </div>
        </div>
        <aside className="flex flex-col justify-between rounded-2xl border border-border/70 bg-card/40 p-4">
          <div>
            <p className="text-[9px] font-semibold uppercase tracking-[.16em] text-muted-foreground">Work presence</p>
            <h3 className="mt-2 text-sm font-semibold">A companion, not another assistant.</h3>
            <p className="mt-2 text-[11px] leading-5 text-muted-foreground">Your selected character appears in the Work welcome, the shared AgentSam shell, and the desktop pet. Its idle and working animations follow the session state.</p>
          </div>
          <button type="button" onClick={() => window.dispatchEvent(new CustomEvent('agentsam:navigate', { detail: { to: '/admin/agentsam' } }))} className="mt-4 inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-foreground px-3 text-[11px] font-semibold text-background hover:opacity-90">Open Work <ArrowRight className="size-3.5" /></button>
        </aside>
      </section>

      <section className="space-y-3">
        <div className="flex items-end justify-between gap-2">
          <h3 className="text-sm font-semibold">Your companion library</h3>
          <button type="button" onClick={() => setView('habitats')} className="text-[11px] text-muted-foreground hover:text-foreground">Explore habitats</button>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
          {allCompanions.filter((item) => item.selectable).map((item) => <button key={item.id} type="button" onClick={() => void choose(item.id)}
            disabled={saving || loading || Boolean(error)} aria-pressed={item.id === settings.activeId}
            className={'flex min-w-0 items-center gap-2 rounded-xl border p-2 text-left hover:bg-muted/30 ' +
              (item.id === settings.activeId ? 'border-primary/50 bg-primary/5' : 'border-border/70')}>
            <span className="sr-only">Choose companion {item.name}</span>
            <Portrait companion={item} />
            <span className="min-w-0">
              <span className="block truncate text-xs font-semibold">{item.name}</span>
              <span className="block truncate text-[10px] text-muted-foreground">{item.animal}</span>
            </span>
          </button>)}
        </div>
      </section>
    </> : null}

    {view === 'habitats' ? <>
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div><h3 className="text-sm font-semibold">Explore the habitats</h3><p className="mt-1 text-[10px] text-muted-foreground">Companions are organized by the work they help make possible, not as a flat mascot list.</p></div>
          <span className="text-[9px] text-muted-foreground">{allCompanions.filter((item) => item.selectable).length} selectable · {allCompanions.filter((item) => !item.selectable).length} drafts</span>
        </div>
        {COMPANION_HABITATS.map((habitat) => {
          const habitatCompanions = habitat.companionIds.map((id) => allCompanions.find((item) => item.id === id)).filter((item): item is CompanionProfile => Boolean(item));
          const HabitatIcon = habitat.id === 'bayou-gulf' ? Leaf : habitat.id === 'deep-canopy' ? Sparkles : habitat.id === 'night-shift' ? Moon : Compass;
          return <div key={habitat.id} className="rounded-2xl border border-border/70 bg-card/30 p-3 sm:p-4">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-2.5">
                <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-emerald-400/15 bg-emerald-400/[.06] text-emerald-200"><HabitatIcon className="size-4" /></span>
                <div className="min-w-0"><h4 className="text-[12px] font-semibold">{habitat.name}</h4><p className="text-[9px] font-medium uppercase tracking-[.12em] text-muted-foreground">{habitat.subtitle}</p><p className="mt-1 max-w-2xl text-[10px] leading-4 text-muted-foreground">{habitat.description}</p></div>
              </div>
              <span className="flex shrink-0 flex-wrap justify-end gap-1"><span className={`rounded-full border px-2 py-1 text-[8px] ${habitat.status === 'established' ? 'border-emerald-400/20 bg-emerald-400/10 text-emerald-200' : 'border-border text-muted-foreground'}`}>{habitat.status === 'established' ? 'Established' : habitat.status === 'planned' ? 'Draft' : 'Expansion'}</span><span className="rounded-full border border-border/70 px-2 py-1 text-[8px] text-muted-foreground">{habitat.accessMode === 'included' ? 'Included' : 'Collectible pack'}</span></span>
            </div>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {habitatCompanions.map((companion) => {
                const selected = companion.id === settings.activeId;
                const available = companion.selectable;
                return <button key={`${habitat.id}-${companion.id}`} type="button" aria-pressed={selected} onClick={() => void choose(companion.id)} disabled={!available || saving || loading || Boolean(error)}
                  className={`group flex min-w-0 items-center gap-3 rounded-xl border p-2.5 text-left transition-colors ${selected ? 'border-emerald-400/45 bg-emerald-400/[.07]' : available ? 'border-border/70 bg-background/30 hover:border-border hover:bg-muted/30' : 'cursor-not-allowed border-border/50 bg-background/15 opacity-80'}`}>
                  <Portrait companion={companion} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2"><strong className="truncate text-[11px] font-semibold">{companion.name}</strong>{selected ? <span className="rounded-full bg-emerald-400/10 px-1.5 py-0.5 text-[8px] text-emerald-200">Active</span> : !available ? <span className="rounded-full border border-border px-1.5 py-0.5 text-[8px] text-muted-foreground">Draft</span> : null}</span>
                    <span className="mt-1 block truncate text-[9px] text-muted-foreground">{companion.animal}</span>
                    <span className="mt-1 block line-clamp-2 text-[9px] leading-4 text-muted-foreground/80">{companion.role}</span>
                  </span>
                  <span className={`grid size-6 shrink-0 place-items-center rounded-full border ${selected ? 'border-emerald-300/30 bg-emerald-300/10 text-emerald-100' : 'border-border text-muted-foreground'}`}>{selected ? <Check className="size-3" /> : <ArrowRight className="size-3" />}</span>
                </button>;
              })}
            </div>
          </div>;
        })}
      </section>

      <section className="rounded-2xl border border-border/70 bg-card/30 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><p className="text-[9px] font-semibold uppercase tracking-[.16em] text-emerald-200/75">Py · costume & animation add-on</p><h3 className="mt-2 text-sm font-semibold">{COMPANION_COSTUME_PACKS[0].name}</h3><p className="mt-1 max-w-2xl text-[11px] leading-5 text-muted-foreground">{COMPANION_COSTUME_PACKS[0].description} This extends Py; it does not create a duplicate companion.</p></div>
          <span className="rounded-full border border-border px-2 py-1 text-[8px] text-muted-foreground">10 directions · reference sheet awaiting import</span>
        </div>
        <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-5">{COMPANION_COSTUME_PACKS[0].costumeDirections.map((direction, index) => <div key={direction.id} className="rounded-xl border border-border/60 bg-background/25 p-3"><p className="text-[9px] text-muted-foreground">{String(index + 1).padStart(2, '0')}</p><p className="mt-1 text-[10px] font-semibold">{direction.name}</p><p className="mt-1 text-[9px] leading-4 text-muted-foreground">{direction.focus}</p></div>)}</div>
      </section>

      <section className="grid gap-3 xl:grid-cols-2">
        <div className="rounded-2xl border border-emerald-400/20 bg-emerald-400/[.045] p-4">
          <p className="text-[9px] font-semibold uppercase tracking-[.16em] text-emerald-200/75">Pack chemistry</p>
          <h3 className="mt-2 text-sm font-semibold">{COMPANION_DUO_DYNAMICS[0].title}</h3>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">{COMPANION_DUO_DYNAMICS[0].description}</p>
          <div className="mt-3 flex items-center gap-2 text-[10px] text-muted-foreground"><strong className="text-foreground">Geaux</strong><ArrowRight className="size-3" /><strong className="text-foreground">Bella</strong><span>· strategy to execution</span></div>
          <button type="button" onClick={() => emitCompanionHandoff({ fromId: 'geaux', toId: 'bella', context: 'strategy-to-execution' })} className="mt-4 inline-flex h-8 items-center gap-2 rounded-lg border border-emerald-300/25 px-3 text-[10px] font-medium text-emerald-100 hover:bg-emerald-300/10">Preview handoff <ArrowRight className="size-3" /></button>
        </div>
        <div className="rounded-2xl border border-border/70 bg-card/30 p-4">
          <p className="text-[9px] font-semibold uppercase tracking-[.16em] text-muted-foreground">Desktop pet mode</p>
          <h3 className="mt-2 text-sm font-semibold">Keep a status buddy nearby.</h3>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">Choose a second companion to stay visible while your primary pet remains in the shell. Runtime and work signals can make the buddy work, rest, celebrate, or call attention to a warning.</p>
          <label className="mt-4 block"><span className="mb-1.5 block text-[10px] font-medium">Status companion</span><select value={settings.secondaryId || ''} onChange={(event) => void saveBuddySettings(event.target.value, Boolean(event.target.value))} disabled={loading || saving || Boolean(error)} className="h-9 w-full rounded-lg border border-border bg-background/60 px-3 text-xs"><option value="">No second companion</option>{allCompanions.filter((item) => item.selectable && item.id !== settings.activeId).map((item) => <option key={item.id} value={item.id}>{item.name} · {item.animal}</option>)}</select></label>
          <label className="mt-3 flex items-center gap-2 text-[10px] text-muted-foreground"><input type="checkbox" checked={settings.desktopBuddyEnabled} disabled={!settings.secondaryId || loading || saving || Boolean(error)} onChange={(event) => void saveBuddySettings(settings.secondaryId || '', event.target.checked)} className="accent-emerald-400" /> Show the status buddy in the desktop corner</label>
        </div>
      </section>

      <section className="grid gap-3 xl:grid-cols-2">
        <div className="rounded-2xl border border-border/70 bg-card/30 p-4">
          <p className="text-[9px] font-semibold uppercase tracking-[.16em] text-muted-foreground">State-driven unlocks</p>
          <h3 className="mt-2 text-sm font-semibold">Let progress earn personality.</h3>
          <div className="mt-3 space-y-2">{COMPANION_MILESTONE_UNLOCKS.map((unlock) => <div key={unlock.id} className="flex items-start justify-between gap-3 rounded-xl border border-border/60 bg-background/25 p-3"><div><p className="text-[10px] font-semibold">{unlock.title}</p><p className="mt-1 text-[9px] text-muted-foreground">{unlock.milestone} · {unlock.companionId === 'coder' ? 'Coder' : 'Py'}</p><p className="mt-1 text-[9px] text-muted-foreground">Animation: {unlock.animationId}</p></div><span className="shrink-0 rounded-full border border-border px-2 py-1 text-[8px] text-muted-foreground">Art queued</span></div>)}</div>
          <p className="mt-3 text-[9px] leading-4 text-muted-foreground">Milestone rules are catalogued; verified GitHub and runtime event sources still need to feed the unlock ledger before rewards can be granted.</p>
        </div>
        <div className="rounded-2xl border border-border/70 bg-card/30 p-4">
          <p className="text-[9px] font-semibold uppercase tracking-[.16em] text-muted-foreground">{COMPANION_COMMISSIONING.tier}</p>
          <h3 className="mt-2 text-sm font-semibold">{COMPANION_COMMISSIONING.name}</h3>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">{COMPANION_COMMISSIONING.description}</p>
          <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">{COMPANION_COMMISSIONING.deliverables.map((item) => <li key={item} className="flex items-start gap-2 text-[9px] text-muted-foreground"><Check className="mt-0.5 size-3 shrink-0 text-emerald-300" />{item}</li>)}</ul>
          <button type="button" onClick={startAgencyBrief} disabled={loading || saving || Boolean(error)} className="mt-4 inline-flex h-8 items-center gap-2 rounded-lg border border-emerald-300/25 px-3 text-[10px] font-medium text-emerald-100 hover:bg-emerald-300/10">Start a brand mascot brief <WandSparkles className="size-3" /></button>
        </div>
      </section>
    </> : null}

    {view === 'scenes' ? <CompanionScenesPanel /> : null}

    {view === 'animations' ? <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div><h3 className="text-sm font-semibold">{activeCompanion.name} · animations</h3><p className="mt-1 text-[10px] leading-4 text-muted-foreground">Review core actions and character-specific animations.</p></div>
          {activeCompanion.custom ? <button type="button" onClick={() => editCompanion(activeCompanion.custom!)} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-medium hover:bg-muted"><Plus className="size-3.5" /> Add animation</button> : null}
        </div>
        <Preview companion={activeCompanion} state={selectedPreviewState?.label || previewState} srcOverride={selectedPreviewState?.src} />
        <div className="flex flex-wrap gap-2">
          {previewStates.map((state) => <button key={state.id} type="button" onClick={() => setPreviewState(state.id)} aria-pressed={previewState === state.id}
            className={`rounded-lg border px-2.5 py-1.5 text-[10px] ${previewState === state.id ? 'border-cyan-400/40 bg-cyan-400/10 text-cyan-100' : 'border-border text-muted-foreground hover:bg-muted'}`}>{state.label}</button>)}
        </div>
      </div>
      <aside className="rounded-xl border border-border/70 bg-card/40 p-4">
        <p className="text-[9px] font-semibold uppercase tracking-[.16em] text-muted-foreground">State description</p>
        <h4 className="mt-2 text-sm font-semibold">{selectedPreviewState?.label || 'Idle'}</h4>
        <p className="mt-1 text-[11px] leading-5 text-muted-foreground">{selectedPreviewState?.description || 'At rest and ready for the next task.'}</p>
        {activeCompanion.builtIn ? <CompanionAnimationExtensions companion={activeCompanion} onCreated={setPreviewState} /> : null}
        {!activeCompanion.builtIn ? <p className="mt-4 rounded-lg border border-amber-400/20 bg-amber-400/5 p-3 text-[10px] leading-5 text-amber-100/80">This custom companion has a profile only. Build its transparent animation package in Work to activate these states.</p> : null}
        <button type="button" onClick={() => setView('library')} className="mt-4 h-8 rounded-lg border border-border px-3 text-[10px] text-muted-foreground hover:bg-muted">Back to library</button>
      </aside>
    </section> : null}

    {loading ? <p className="text-[9px] text-muted-foreground">Refreshing saved companion settings…</p> : null}
  </div>;
}
