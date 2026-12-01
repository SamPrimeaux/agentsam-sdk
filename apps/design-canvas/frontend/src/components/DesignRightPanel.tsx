import { useState, type ReactNode } from 'react';
import { BarChart3, ChevronDown, ChevronRight, Hash, Image as ImageIcon, PenTool, Play, Shapes, StickyNote, Table2, Type, X } from 'lucide-react';
import type { Artboard, CreativeObject } from '../creative-model';

export type PanelTab = 'properties' | 'layers' | 'code' | 'adjust';
const TABS: { id: PanelTab; label: string }[] = [
  { id: 'properties', label: 'Properties' }, { id: 'layers', label: 'Layers' }, { id: 'code', label: 'Code' }, { id: 'adjust', label: 'Adjust' },
];

function objectIcon(object: CreativeObject): ReactNode {
  if (object.type === 'text') return <Type size={13}/>;
  if (object.type === 'image') return <ImageIcon size={13}/>;
  if (object.type === 'media') return <Play size={13}/>;
  if (object.type === 'chart') return <BarChart3 size={13}/>;
  if (object.type === 'table') return <Table2 size={13}/>;
  if (/note/i.test(object.name)) return <StickyNote size={13}/>;
  if (/draw|path|pen/i.test(object.name)) return <PenTool size={13}/>;
  return <Shapes size={13}/>;
}

/** Source view of the selection, in the same `@key: value` form the design source files use. */
export function sourceFor(board: Artboard | undefined, selected: CreativeObject | undefined): string {
  if (!board) return '';
  const lines: string[] = [];
  const push = (key: string, value: unknown) => {
    if (value === undefined || value === null || value === '' || typeof value === 'object') return;
    const text = String(value);
    lines.push('@' + key + ': ' + (text.length > 72 ? text.slice(0, 72) + '…' : text));
  };
  if (selected) {
    lines.push('<dc-' + selected.type + '>');
    ['name', 'x', 'y', 'w', 'h', 'text', 'fontFamily', 'fontSize', 'weight', 'color', 'fill', 'radius', 'opacity', 'shape'].forEach(key => push(key, (selected as Record<string, unknown>)[key]));
  } else {
    lines.push('<dc-artboard>');
    push('name', board.name); push('width', board.width); push('height', board.height); push('background', (board as Record<string, unknown>).background);
    push('objects', board.objects.length);
  }
  return lines.join('\n');
}

export function DesignRightPanel({ title, boards, board, selectedId, tab, onTab, onClose, onSelectBoard, onSelectObject, properties }: {
  title: string; boards: Artboard[]; board?: Artboard; selectedId: string; tab: PanelTab;
  onTab: (tab: PanelTab) => void; onClose: () => void;
  onSelectBoard: (id: string) => void; onSelectObject: (id: string) => void; properties: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const selected = board?.objects.find(item => item.id === selectedId);
  return <div className="dcx-rp">
    <div className="dcx-rp-tabs" role="tablist" aria-label="Design panel">
      {TABS.map(item => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} className={tab === item.id ? 'active' : ''} onClick={() => onTab(item.id)}>{item.label}</button>)}
      <button type="button" className="dcx-rp-close" aria-label="Close panel" onClick={onClose}><X size={16}/></button>
    </div>
    <div className="dcx-rp-body">
      {tab === 'properties' ? properties : null}
      {tab === 'layers' ? <ul className="dcx-rp-tree">
        <li className="dcx-rp-row is-title"><span className="dcx-rp-ico"><Type size={13}/></span><span className="dcx-rp-name">Title “{title}”</span></li>
        {boards.map(item => {
          const open = !collapsed[item.id];
          return <li key={item.id}>
            <div className={'dcx-rp-row' + (item.id === board?.id && !selectedId ? ' active' : '')}>
              <button type="button" className="dcx-rp-chevron" aria-label={open ? 'Collapse' : 'Expand'} onClick={() => setCollapsed(prev => ({ ...prev, [item.id]: open }))}>{open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}</button>
              <button type="button" className="dcx-rp-pick" onClick={() => onSelectBoard(item.id)}><span className="dcx-rp-ico"><Hash size={13}/></span><span className="dcx-rp-name">{item.name}</span></button>
            </div>
            {open ? <ul className="dcx-rp-children">{[...item.objects].reverse().map(object => <li key={object.id}>
              <button type="button" className={'dcx-rp-row dcx-rp-pick' + (object.id === selectedId ? ' active' : '')} onClick={() => { if (item.id !== board?.id) onSelectBoard(item.id); onSelectObject(object.id); }}>
                <span className="dcx-rp-ico">{objectIcon(object)}</span><span className="dcx-rp-name">{object.name || object.type}</span>
              </button>
            </li>)}</ul> : null}
          </li>;
        })}
      </ul> : null}
      {tab === 'code' ? (selected || board ? <pre className="dcx-rp-code">{sourceFor(board, selected)}</pre> : <p className="dcx-rp-empty">Nothing selected</p>) : null}
      {tab === 'adjust' ? <p className="dcx-rp-empty">This design has no adjustable controls yet - describe what you want to refine and AgentSam will add a control panel for it. The controls appear here when it finishes.</p> : null}
    </div>
  </div>;
}
