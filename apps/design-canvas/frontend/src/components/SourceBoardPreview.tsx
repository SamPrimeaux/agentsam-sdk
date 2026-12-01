import { useEffect, useMemo, useRef, useState } from 'react';
import sourceDocuments from '../source-documents.generated.json';

const documents = sourceDocuments as Record<string, string>;
export type PreviewBoard = { title: string; family: string; filename: string; width: number; height: number };

function previewDoc(board: PreviewBoard, assetsBase: string): string {
  const content = documents[board.family + '/' + board.filename];
  if (!content) return '';
  const folder = board.filename.includes('/') ? board.filename.slice(0, board.filename.lastIndexOf('/') + 1) : '';
  return '<base href="' + new URL(assetsBase + '/' + board.family + '/' + folder, location.href).href + '">' + content;
}

/** Live, scaled, non-interactive render of a source artboard; loads when scrolled near. */
export function SourceBoardPreview({ board, assetsBase }: { board: PreviewBoard; assetsBase: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const [live, setLive] = useState(false);
  useEffect(() => {
    const node = host.current; if (!node) return;
    const measure = () => setScale(node.clientWidth / Math.max(board.width, 1));
    measure();
    const resize = new ResizeObserver(measure); resize.observe(node);
    const seen = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) { setLive(true); seen.disconnect(); } }, { rootMargin: '240px' });
    seen.observe(node);
    return () => { resize.disconnect(); seen.disconnect(); };
  }, [board.width]);
  const doc = useMemo(() => (live ? previewDoc(board, assetsBase) : ''), [live, board, assetsBase]);
  return (
    <div ref={host} className="dcx-template-card-art sbp" style={{ aspectRatio: board.width + ' / ' + board.height, maxHeight: 220 }}>
      {doc && scale > 0 ? <iframe title={board.title} srcDoc={doc} sandbox="allow-scripts" tabIndex={-1} style={{ width: board.width, height: board.height, transform: 'scale(' + scale + ')' }} /> : null}
    </div>
  );
}
