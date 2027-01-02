import { useEffect, useMemo, useRef, useState } from 'react';
import "./composer-library.css";
import { Box, Check, FileText, Film, FolderOpen, Image as ImageIcon, Paperclip, Search, X } from 'lucide-react';
import { classifyAsset, formatBytes, guessMime, previewUrl, providerLabel, providerOf, type MediaAsset, type MediaKind } from '@/components/media/media-utils';
import { acceptsChatFile, maxChatFileBytes, isVisionChatImage, MAX_CHAT_IMAGE_BYTES } from '@/lib/content/chat-images';
import { IconAction } from '@/components/ui/icon-action';
import { useCurrentUserState } from '@/lib/auth/use-current-user';

type LibraryFilter = 'all' | 'image' | 'video' | 'model' | 'file';
const FILTERS: Array<{ id: LibraryFilter; label: string }> = [
  { id: 'all', label: 'All files' },
  { id: 'image', label: 'Images' },
  { id: 'video', label: 'Videos' },
  { id: 'model', label: '3D & CAD' },
  { id: 'file', label: 'Documents' },
];
type LibraryAsset = MediaAsset & { original?: string };
type LibraryResource = {
  id: string; name: string; mime?: string; sizeBytes?: number; preview?: string;
  original?: string; source?: string; bucketName?: string; deleted?: boolean;
};
const MAX_SELECTED = 20;

function mimeFor(asset: MediaAsset): string {
  return String(asset.mime_type || asset.content_type || guessMime(asset.filename || '')).toLowerCase();
}

function canAttach(asset: MediaAsset): boolean {
  const mime = mimeFor(asset);
  const size = Number(asset.size_bytes || 0);
  if (isVisionChatImage({name:asset.filename||'',type:mime,size})) {
    return !size || size <= MAX_CHAT_IMAGE_BYTES;
  }
  return acceptsChatFile(asset.filename || '', mime) && (!size || size <= maxChatFileBytes({name:asset.filename||'',type:mime}));
}

function kindLabel(kind: MediaKind): string {
  if (kind === 'image') return 'Image';
  if (kind === 'video') return 'Video';
  if (kind === 'model') return '3D / CAD';
  return 'File';
}

function AssetGlyph({ kind }: { kind: MediaKind }) {
  if (kind === 'image') return <ImageIcon size={25} aria-hidden="true" />;
  if (kind === 'video') return <Film size={25} aria-hidden="true" />;
  if (kind === 'model') return <Box size={25} aria-hidden="true" />;
  return <FileText size={25} aria-hidden="true" />;
}

/** Select owner-authorized library assets; download original bytes before staging conversation attachments. */
export function ComposerLibraryPicker({ open, onClose, onAttach }: {
  open: boolean; onClose: () => void; onAttach: (files: File[]) => Promise<number>;
}) {
  const { user } = useCurrentUserState();
  const accountId = user?.accountId || user?.id || "";
  const [assets, setAssets] = useState<LibraryAsset[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<LibraryFilter>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setNotice('');
    setSelectedIds(new Set());
    setAssets([]);
    if (!accountId) { setLoading(false); setError('Sign in to browse your library.'); return; }
    void (async () => {
      const response = await fetch('/api/work/snapshot?surface=artifacts', {
        signal: controller.signal, credentials: 'same-origin',
        headers: { accept: 'application/json', 'x-agentsam-account': accountId },
      });
      const body = await response.json();
      if (!response.ok) throw new Error(String(body.error || 'Library unavailable'));
      const resources: LibraryResource[] = body.artifacts || body.snapshot?.artifacts || [];
      if (controller.signal.aborted) return;
      const rows: LibraryAsset[] = resources.filter(row => !row.deleted).map(row => ({
        id: row.id, filename: row.name, mime_type: row.mime || guessMime(row.name),
        size_bytes: row.sizeBytes, thumbnail_url: row.preview || undefined,
        original: row.original && /^\/api\/work\/library\/(artifacts|media)\/[A-Za-z0-9_-]+\/file(?:\?account=[a-f0-9]{32})?$/i.test(row.original)
          ? row.original : undefined,
        source: row.source, r2_bucket: row.bucketName,
      })).filter(canAttach);
      setAssets(rows);
      if (rows.some(row => !row.original)) setNotice('Preview-only resources are shown, but only preserved originals can be attached.');
    })().catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Library unavailable');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [open, accountId]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return assets.filter(asset => {
      const kind = classifyAsset(asset);
      const matchesKind = filter === 'all' || kind === filter;
      const matchesQuery = !needle || [
        asset.filename,
        providerLabel(providerOf(asset)),
        asset.r2_bucket || '',
      ].join(' ').toLowerCase().includes(needle);
      return matchesKind && matchesQuery;
    });
  }, [assets, filter, query]);

  const selectedAssets = useMemo(
    () => assets.filter(asset => selectedIds.has(asset.id)),
    [assets, selectedIds],
  );

  function toggleSelected(asset: LibraryAsset) {
    if (!asset.original) return;
    if (selectedIds.has(asset.id)) {
      setSelectedIds(current => {
        const next = new Set(current);
        next.delete(asset.id);
        return next;
      });
      return;
    }
    if (selectedIds.size >= MAX_SELECTED) {
      setError(`A message can include up to ${MAX_SELECTED} attachments.`);
      return;
    }
    setSelectedIds(current => new Set(current).add(asset.id));
  }

  async function attachSelected() {
    if (!selectedAssets.length || attaching) return;
    setAttaching(true);
    setError('');
    const files: File[] = [];
    const failures: string[] = [];
    for (const asset of selectedAssets) {
      const url = asset.original;
      if (!url) {
        failures.push(`${asset.filename}: original file URL unavailable`);
        continue;
      }
      try {
        const response = await fetch(url, {
          credentials: 'same-origin', cache: 'no-store', redirect: 'error',
          headers: { 'x-agentsam-account': accountId },
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        const type = !blob.type || blob.type === "application/octet-stream" ? mimeFor(asset) : blob.type;
        const name = asset.filename || 'library-file';
        if (!blob.size) throw new Error('original file is empty');
        if (asset.size_bytes && blob.size !== asset.size_bytes) throw new Error('original size does not match the library record');
        if (mimeFor(asset)==='image/gif' && type!=='image/gif') throw new Error('original GIF was not returned by the library');
        const isChatImage = isVisionChatImage({name,type,size:blob.size});
        if (!isChatImage && (!acceptsChatFile(name, type) || blob.size > maxChatFileBytes({name,type}))) {
          throw new Error('file exceeds the supported size limit');
        }
        files.push(new File([blob], name, { type }));
      } catch (cause) {
        failures.push(`${asset.filename}: ${cause instanceof Error ? cause.message : 'could not download'}`);
      }
    }
    try {
      const attached = files.length ? await onAttach(files) : 0;
      if (attached < files.length) failures.push((files.length-attached)+" file(s) could not be staged.");
      if (failures.length) {
        setError(`Attached ${attached} file(s). ${failures.slice(0, 3).join(' · ')}`);
        if (attached) setSelectedIds(new Set());
      } else {
        onClose();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Some selected files could not be attached.');
    } finally {
      setAttaching(false);
    }
  }

  if (!open) return null;
  return (
    <dialog ref={dialogRef} className="as-composer-library-backdrop" aria-label="Add from library" onCancel={event => { event.preventDefault(); if (!attaching) onClose(); }} onPointerDown={event => { if (event.target === event.currentTarget && !attaching) onClose(); }}>
      <section className="as-composer-library-dialog">
        <header className="as-composer-library-header">
          <div>
            <strong><FolderOpen size={18} aria-hidden="true" /> Add from library</strong>
            <small>Choose existing media and files to attach to this message.</small>
          </div>
          <IconAction type="button" label="Close library" onClick={onClose} disabled={attaching}><X size={18} /></IconAction>
        </header>

        <label className="as-composer-library-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" placeholder="Search names and sources…" aria-label="Search your library" value={query} onChange={event => setQuery(event.target.value)} />
        </label>

        <nav className="as-composer-library-filters" aria-label="Filter library files">
          {FILTERS.map(item => (
            <button type="button" key={item.id} data-active={filter === item.id} aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>
              {item.label}
            </button>
          ))}
        </nav>

        {loading ? <p className="as-composer-library-message" role="status">Loading your connected library…</p> : null}
        {error ? <p className="as-composer-library-message is-error" role="alert">{error}</p> : null}
        {!loading && !error && !filtered.length ? <p className="as-composer-library-message">No matching files were found in your account library.</p> : null}
        {notice ? <p className="as-composer-library-notice" role="status">{notice}</p> : null}

        <div className="as-composer-library-grid">
          {filtered.map(asset => {
            const kind = classifyAsset(asset);
            const selected = selectedIds.has(asset.id);
            const preview = kind === 'image' ? previewUrl(asset) : asset.thumbnail_url || '';
            return (
              <button
                type="button"
                key={asset.id}
                className="as-composer-library-card"
                data-selected={selected}
                aria-pressed={selected}
                disabled={attaching || !asset.original || (!selected && selectedIds.size >= MAX_SELECTED)}
                onClick={() => toggleSelected(asset)}
                title={asset.original ? asset.filename : "Original unavailable; preview only"}
              >
                <span className="as-composer-library-thumb">
                  {preview ? <img src={preview} alt="" loading="lazy" /> : <AssetGlyph kind={kind} />}
                  {selected ? <span className="as-composer-library-check"><Check size={15} aria-hidden="true" /></span> : null}
                </span>
                <span className="as-composer-library-card-name">{asset.filename}</span>
                <span className="as-composer-library-card-meta">{kindLabel(kind)} · {formatBytes(asset.size_bytes)}</span>
                <span className="as-composer-library-card-source">{asset.original ? providerLabel(providerOf(asset)) : "Preview only"}</span>
              </button>
            );
          })}
        </div>

        <footer className="as-composer-library-footer">
          <span><Paperclip size={14} aria-hidden="true" /> {selectedIds.size} selected · up to {MAX_SELECTED} files</span>
          <div>
            <a href="/admin/library" target="_blank" rel="noreferrer">Open full Library</a>
            <button type="button" className="as-composer-library-attach" disabled={!selectedIds.size || attaching} onClick={() => void attachSelected()}>
              {attaching ? 'Attaching…' : selectedIds.size ? `Attach ${selectedIds.size} file${selectedIds.size === 1 ? '' : 's'}` : 'Attach selected'}
            </button>
          </div>
        </footer>
      </section>
    </dialog>
  );
}
