import { useCallback, useEffect, useState } from 'react';
import { Archive, Heart, Pencil, Pin, Plus, X } from 'lucide-react';
import { AgentInstructionsEditor } from '@inneranimalmedia/agentsam-settings/frontend';

/**
 * SOUL and MEMORY cards for the companion profile.
 *
 * SOUL and IDENTITY are the account's designated documents in
 * agentsam_rules_document (rule_key 'soul' / 'identity', title convention
 * on older installs), edited through the existing rules endpoint in the
 * shared fullscreen document editor. IDENTITY holds who AgentSam is —
 * name, character, vibe, emoji — as plain markdown fields.
 *
 * MEMORY is an editable view over agentsam_memory through the in-repo
 * commit path (specified hash algorithm, revision + outbox faithful).
 * Confidential and secret records are withheld by the endpoint and never
 * render or edit here.
 */

type RuleRecord = {
  id: string;
  name: string;
  content: string;
  version: number;
  enabled: boolean;
  applyMode: string;
  globs: string;
  ruleKey: string | null;
  updatedAt: number | null;
};

type MemoryRecord = {
  id: string;
  key: string;
  type: string;
  title: string | null;
  summary: string | null;
  content: string;
  importance: number | null;
  pinned: boolean;
  tags: string[];
  sensitivity: string;
  revision: number;
  source: string | null;
  createdAt: number | null;
  updatedAt: number | null;
};

type MemoryState = {
  available: boolean;
  writable: boolean;
  memories: MemoryRecord[];
  withheldCount: number;
};

async function identityRequest<T extends { ok?: boolean; error?: string }>(
  path: string,
  init?: { method: string; body?: unknown },
): Promise<{ status: number; data: T }> {
  const result = await fetch(path, {
    method: init?.method ?? 'GET',
    credentials: 'same-origin',
    headers: { accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}) },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await result.json().catch(() => ({ ok: false, error: 'invalid_response' })) as T;
  return { status: result.status, data };
}

function formatDate(epochSeconds: number | null): string | null {
  if (!epochSeconds) return null;
  return new Date(epochSeconds * 1000).toLocaleDateString([], {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

function findDesignated(rules: RuleRecord[], key: string, title: string): RuleRecord | null {
  return rules.find(rule => rule.ruleKey === key)
    ?? rules.find(rule => rule.name.trim().toUpperCase() === title)
    ?? null;
}

type DesignatedKind = 'soul' | 'identity';
const DESIGNATED: Record<DesignatedKind, { key: string; title: string }> = {
  soul: { key: 'soul', title: 'SOUL' },
  identity: { key: 'identity', title: 'IDENTITY' },
};

export function CompanionIdentityCards() {
  const [documents, setDocuments] = useState<Record<DesignatedKind, RuleRecord | null>>({ soul: null, identity: null });
  const [documentsAvailable, setDocumentsAvailable] = useState<boolean | null>(null);
  const [memory, setMemory] = useState<MemoryState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [openCard, setOpenCard] = useState<DesignatedKind | 'memory' | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [rulesResult, memoryResult] = await Promise.allSettled([
      identityRequest<{ ok: boolean; rules?: RuleRecord[]; access?: { update?: boolean } }>('/api/settings/rules'),
      identityRequest<{ ok: boolean } & Partial<MemoryState>>('/api/settings/memory'),
    ]);
    let failed = false;
    if (rulesResult.status === 'fulfilled' && rulesResult.value.data.ok) {
      const rules = rulesResult.value.data.rules ?? [];
      setDocuments({
        soul: findDesignated(rules, DESIGNATED.soul.key, DESIGNATED.soul.title),
        identity: findDesignated(rules, DESIGNATED.identity.key, DESIGNATED.identity.title),
      });
      setDocumentsAvailable(rulesResult.value.data.access?.update === true);
    } else failed = true;
    if (memoryResult.status === 'fulfilled' && memoryResult.value.data.ok) {
      setMemory({
        available: memoryResult.value.data.available === true,
        writable: memoryResult.value.data.writable === true,
        memories: memoryResult.value.data.memories ?? [],
        withheldCount: memoryResult.value.data.withheldCount ?? 0,
      });
    } else failed = true;
    setLoadError(failed ? 'Identity, SOUL, and MEMORY could not be loaded.' : null);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (openCard !== 'memory') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenCard(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openCard]);

  const openDocument = (kind: DesignatedKind) => {
    setDraft(documents[kind]?.content ?? '');
    setSaveError(null);
    setOpenCard(kind);
  };

  const saveDocument = async (kind: DesignatedKind) => {
    const { key, title } = DESIGNATED[kind];
    const content = draft.trim();
    if (content.length < 8) {
      setSaveError('Write a little more before saving — a sentence or two is enough to start.');
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      let existing = documents[kind];
      if (!existing) {
        const created = await identityRequest<{ ok: boolean; rule?: RuleRecord; error?: string }>(
          '/api/settings/rules',
          { method: 'POST', body: { name: title, content, applyMode: 'always', globs: '', ruleKey: key, enabled: true } },
        );
        if (created.status === 409 && created.data.rule) {
          existing = created.data.rule;
        } else if (!created.data.ok) {
          throw new Error(created.data.error || 'save_failed');
        }
      }
      if (existing) {
        const updated = await identityRequest<{ ok: boolean; error?: string }>(
          `/api/settings/rules/${encodeURIComponent(existing.id)}`,
          { method: 'PUT', body: { name: existing.name || title, content, applyMode: existing.applyMode || 'always', globs: existing.globs || '' } },
        );
        if (!updated.data.ok) throw new Error(updated.data.error || 'save_failed');
      }
      setOpenCard(null);
      await refresh();
    } catch {
      setSaveError(`${title} could not be saved. Your draft is still here — try again.`);
    } finally {
      setSaving(false);
    }
  };

  type MemoryDraft = {
    id: string | null;
    key: string;
    type: string;
    title: string;
    content: string;
    summary: string;
    importance: number;
    tags: string;
    pinned: boolean;
    sensitivity: string;
  };
  const [memoryDraft, setMemoryDraft] = useState<MemoryDraft | null>(null);
  const [memorySaving, setMemorySaving] = useState(false);
  const [memoryError, setMemoryError] = useState<string | null>(null);

  const openMemoryCreate = () => {
    setMemoryError(null);
    setMemoryDraft({
      id: null, key: 'fact:general:', type: 'fact', title: '', content: '',
      summary: '', importance: 5, tags: '', pinned: false, sensitivity: 'normal',
    });
  };
  const openMemoryEdit = (record: MemoryRecord) => {
    setMemoryError(null);
    setMemoryDraft({
      id: record.id, key: record.key, type: record.type,
      title: record.title ?? '', content: record.content,
      summary: record.summary ?? '', importance: record.importance ?? 5,
      tags: record.tags.join(', '), pinned: record.pinned,
      sensitivity: record.sensitivity || 'normal',
    });
  };
  const saveMemory = async () => {
    if (!memoryDraft) return;
    if (!/^[a-z][a-z0-9_-]*:[a-z0-9_-]+:[a-z0-9_-]+$/i.test(memoryDraft.key.trim())) {
      setMemoryError('Give this record a key like fact:general:city — type, area, and name.');
      return;
    }
    if (!memoryDraft.content.trim()) {
      setMemoryError('Write what AgentSam should remember before saving.');
      return;
    }
    setMemorySaving(true);
    setMemoryError(null);
    const body = {
      key: memoryDraft.key.trim().toLowerCase(),
      type: memoryDraft.type,
      title: memoryDraft.title.trim() || null,
      content: memoryDraft.content.trim(),
      summary: memoryDraft.summary.trim() || null,
      importance: memoryDraft.importance,
      tags: memoryDraft.tags.split(',').map(tag => tag.trim()).filter(Boolean),
      pinned: memoryDraft.pinned,
      sensitivity: memoryDraft.sensitivity,
      idempotencyKey: `panel_${memoryDraft.id ?? memoryDraft.key.trim().toLowerCase()}_${Date.now()}`,
    };
    try {
      const result = memoryDraft.id
        ? await identityRequest<{ ok: boolean; error?: string }>(
            `/api/settings/memory/${encodeURIComponent(memoryDraft.id)}`, { method: 'PUT', body })
        : await identityRequest<{ ok: boolean; error?: string }>(
            '/api/settings/memory', { method: 'POST', body });
      if (!result.data.ok) throw new Error(result.data.error || 'save_failed');
      setMemoryDraft(null);
      await refresh();
    } catch {
      setMemoryError('This record could not be saved. Your draft is still here — try again.');
    } finally {
      setMemorySaving(false);
    }
  };
  const archiveMemory = async (record: MemoryRecord) => {
    setMemorySaving(true);
    setMemoryError(null);
    try {
      const result = await identityRequest<{ ok: boolean; error?: string }>(
        `/api/settings/memory/${encodeURIComponent(record.id)}/archive`,
        { method: 'POST', body: {} });
      if (!result.data.ok) throw new Error(result.data.error || 'archive_failed');
      setMemoryDraft(null);
      await refresh();
    } catch {
      setMemoryError('This record could not be archived — try again.');
    } finally {
      setMemorySaving(false);
    }
  };


  const soul = documents.soul;
  const soulDate = formatDate(soul?.updatedAt ?? null);
  const identityDate = formatDate(documents.identity?.updatedAt ?? null);
  const latestMemory = memory?.memories.reduce<number | null>(
    (latest, record) => (record.updatedAt && (!latest || record.updatedAt > latest) ? record.updatedAt : latest),
    null,
  ) ?? null;
  const memoryDate = formatDate(latestMemory);

  return <>
    <div className="companion-identity-name">
      <div className="companion-identity-name__text">
        <strong>AgentSam</strong>
        <span>{documentsAvailable === false ? 'Identity unavailable'
          : identityDate ? `Identity · ${identityDate}` : 'Identity not written yet'}</span>
      </div>
      <button type="button" className="companion-identity-name__edit"
        disabled={documentsAvailable === false} onClick={() => openDocument('identity')}
        aria-label={documents.identity ? 'Edit AgentSam identity' : 'Write AgentSam identity'}>
        <Pencil size={14} aria-hidden="true" /> Edit
      </button>
    </div>
    <div className="companion-identity-cards">
      <button type="button" className="companion-identity-card" data-card="soul"
        disabled={documentsAvailable === false} onClick={() => openDocument('soul')}
        aria-label={soul ? 'Open SOUL, your persona document' : 'Write SOUL, your persona document'}>
        <span className="companion-identity-card__label">SOUL</span>
        <span className="companion-identity-card__sub">Who AgentSam is</span>
        <span className="companion-identity-card__foot">
          <span>{documentsAvailable === false ? 'Unavailable' : soulDate ?? 'Not written yet'}</span>
          <Heart size={14} aria-hidden="true" />
        </span>
      </button>
      <button type="button" className="companion-identity-card" data-card="memory"
        disabled={memory !== null && !memory.available} onClick={() => setOpenCard('memory')}
        aria-label="Open MEMORY, what AgentSam has saved">
        <span className="companion-identity-card__label">MEMORY</span>
        <span className="companion-identity-card__sub">What AgentSam has saved</span>
        <span className="companion-identity-card__foot">
          <span>{memory === null ? 'Loading…'
            : !memory.available ? 'Unavailable'
            : memoryDate ?? 'Nothing saved yet'}</span>
          <Heart size={14} aria-hidden="true" />
        </span>
      </button>
    </div>
    {loadError && <p role="alert" className="companion-identity-error">
      {loadError} <button type="button" className="underline" onClick={() => void refresh()}>Try again</button>
    </p>}

    <AgentInstructionsEditor
      open={openCard === 'soul'}
      title="SOUL.md"
      subtitle="Your persona document"
      saveLabel="Save"
      aboutNote={<>About this file. This is AgentSam&rsquo;s persona — the values and habits you want
        AgentSam to hold to in every conversation. You can edit it at any time. Changes are saved
        when you select <strong>Save</strong>.</>}
      documentSubtitle="Values · habits · boundaries"
      placeholder="Write who AgentSam is — how it should show up, what it should care about, where the lines are…"
      editorLabel="SOUL persona document"
      value={draft}
      onChange={setDraft}
      onClose={() => setOpenCard(null)}
      onSave={() => void saveDocument('soul')}
      saving={saving}
      saveDisabled={saving || draft.trim() === (soul?.content ?? '').trim()}
      error={saveError ?? undefined}
    />

    <AgentInstructionsEditor
      open={openCard === 'identity'}
      title="IDENTITY.md"
      subtitle="Who AgentSam is"
      saveLabel="Save"
      aboutNote={<>About this file. This is who AgentSam is — name, character, vibe, and signature
        emoji, in your words. You can edit it at any time. Changes are saved when you
        select <strong>Save</strong>.</>}
      documentSubtitle="Name · character · vibe · emoji"
      placeholder={'# IDENTITY.md\n\n- **Name:** AgentSam\n- **Character:** …\n- **Vibe:** …\n- **Emoji:** …'}
      editorLabel="AgentSam identity document"
      value={draft}
      onChange={setDraft}
      onClose={() => setOpenCard(null)}
      onSave={() => void saveDocument('identity')}
      saving={saving}
      saveDisabled={saving || draft.trim() === (documents.identity?.content ?? '').trim()}
      error={saveError ?? undefined}
    />

    {openCard === 'memory' && memory && (
      <div className="agent-instructions-canvas" role="dialog" aria-modal="true" aria-label="MEMORY, what AgentSam has saved">
        <header className="agent-instructions-canvas__header">
          <button type="button" className="agent-instructions-canvas__icon"
            onClick={() => setOpenCard(null)} aria-label="Close MEMORY" title="Close">
            <X size={19} />
          </button>
          <div className="agent-instructions-canvas__file">
            <strong>MEMORY.md</strong>
            <span>What AgentSam has saved</span>
          </div>
          <div />
          <div />
        </header>
        <main className="agent-instructions-canvas__scroll">
          <article className="agent-instructions-canvas__page">
            <p className="agent-instructions-canvas__note">
              About this file. These are the facts, preferences, and decisions AgentSam has saved
              about you and your work. Edit any record, add a new one, or archive what no longer
              applies — changes are saved when you select <strong>Save record</strong>.
              {memory.withheldCount > 0
                ? ` ${memory.withheldCount} confidential ${memory.withheldCount === 1 ? 'record is' : 'records are'} kept out of this view.`
                : ''}
            </p>
            <h1>MEMORY.md</h1>
            <p className="agent-instructions-canvas__subtitle">
              {memory.memories.length
                ? `${memory.memories.length} saved ${memory.memories.length === 1 ? 'record' : 'records'}`
                : 'Nothing saved yet'}
            </p>
            {!memory.memories.length && !memoryDraft && (
              <p className="companion-memory-empty">
                Nothing saved yet. Add the first record below, or let AgentSam save
                what matters as you work together.
              </p>
            )}
            {memory.writable && !memoryDraft && (
              <button type="button" className="companion-memory-add" onClick={openMemoryCreate}>
                <Plus size={14} aria-hidden="true" /> Add a record
              </button>
            )}
            {memoryError && <p role="alert" className="companion-identity-error">{memoryError}</p>}
            {memoryDraft && (
              <form className="companion-memory-form" onSubmit={event => { event.preventDefault(); void saveMemory(); }}>
                <label>Key
                  <input value={memoryDraft.key} disabled={memoryDraft.id !== null}
                    onChange={event => setMemoryDraft({ ...memoryDraft, key: event.target.value })}
                    placeholder="fact:general:city" autoCapitalize="none" autoCorrect="off" />
                </label>
                <label>Type
                  <select value={memoryDraft.type}
                    onChange={event => setMemoryDraft({ ...memoryDraft, type: event.target.value })}>
                    {['fact', 'preference', 'decision', 'policy', 'state', 'procedure'].map(type =>
                      <option key={type} value={type}>{type}</option>)}
                  </select>
                </label>
                <label>Title
                  <input value={memoryDraft.title}
                    onChange={event => setMemoryDraft({ ...memoryDraft, title: event.target.value })} />
                </label>
                <label>What AgentSam should remember
                  <textarea value={memoryDraft.content} rows={5}
                    onChange={event => setMemoryDraft({ ...memoryDraft, content: event.target.value })} />
                </label>
                <label>Summary <span>(optional)</span>
                  <input value={memoryDraft.summary}
                    onChange={event => setMemoryDraft({ ...memoryDraft, summary: event.target.value })} />
                </label>
                <label>Importance <span>1–10</span>
                  <input type="number" min={1} max={10} value={memoryDraft.importance}
                    onChange={event => setMemoryDraft({ ...memoryDraft, importance: Number(event.target.value) })} />
                </label>
                <label>Tags <span>comma separated</span>
                  <input value={memoryDraft.tags} autoCapitalize="none" autoCorrect="off"
                    onChange={event => setMemoryDraft({ ...memoryDraft, tags: event.target.value })} />
                </label>
                <label>Sensitivity
                  <select value={memoryDraft.sensitivity}
                    onChange={event => setMemoryDraft({ ...memoryDraft, sensitivity: event.target.value })}>
                    <option value="normal">normal</option>
                    <option value="internal">internal</option>
                  </select>
                </label>
                <label className="companion-memory-form__check">
                  <input type="checkbox" checked={memoryDraft.pinned}
                    onChange={event => setMemoryDraft({ ...memoryDraft, pinned: event.target.checked })} />
                  Pinned
                </label>
                <div className="companion-memory-form__actions">
                  <button type="submit" disabled={memorySaving}>
                    {memorySaving ? 'Saving…' : 'Save record'}
                  </button>
                  <button type="button" disabled={memorySaving}
                    onClick={() => { setMemoryDraft(null); setMemoryError(null); }}>
                    Cancel
                  </button>
                </div>
              </form>
            )}
            <div className="companion-memory-records">
              {memory.memories.map(record => (
                <details key={record.id} className="companion-memory-record">
                  <summary>
                    <span className="companion-memory-record__title">
                      {record.pinned && <Pin size={13} aria-label="Pinned" />}
                      {record.title || record.key}
                    </span>
                    <span className="companion-memory-record__meta">
                      {record.type}
                      {formatDate(record.updatedAt) ? ` · ${formatDate(record.updatedAt)}` : ''}
                    </span>
                  </summary>
                  {record.summary && <p className="companion-memory-record__summary">{record.summary}</p>}
                  <p className="companion-memory-record__content">{record.content}</p>
                  {memory.writable && (
                    <div className="companion-memory-record__actions">
                      <button type="button" disabled={memorySaving}
                        onClick={() => openMemoryEdit(record)}>
                        <Pencil size={13} aria-hidden="true" /> Edit
                      </button>
                      <button type="button" disabled={memorySaving}
                        onClick={() => void archiveMemory(record)}>
                        <Archive size={13} aria-hidden="true" /> Archive
                      </button>
                    </div>
                  )}
                </details>
              ))}
            </div>
          </article>
        </main>
      </div>
    )}
  </>;
}
