import { BarChart3, FileText, LayoutTemplate, SwatchBook, Table2, type LucideIcon } from 'lucide-react';
import { CREATIVE_WIDGET_COVERS } from '@inneranimalmedia/agentsam-workbench/creative-covers';

/** The same cover art the gallery shows for each type, so the chat starter, breadcrumb and tiles always match. */
const COVER: Record<string, string | undefined> = {
  slides: CREATIVE_WIDGET_COVERS.slides,
  design: CREATIVE_WIDGET_COVERS.design,
  code: CREATIVE_WIDGET_COVERS['design-in-code'],
  system: CREATIVE_WIDGET_COVERS['design-system'],
  whiteboard: CREATIVE_WIDGET_COVERS.whiteboard,
};
/** Types without cover art get a theme-tinted tile with a plain glyph. */
const GLYPH: Record<string, LucideIcon> = { document: FileText, spreadsheet: Table2, page: LayoutTemplate, data: BarChart3, brands: SwatchBook };
const ALIASES: Record<string, string> = { presentation: 'slides', sheets: 'spreadsheet', doc: 'document', docs: 'document', 'design-system': 'system', brand: 'brands' };

type Props = { entry?: string; size?: number; title?: string; className?: string; /** 10:7 gallery tile instead of the square icon. */ wide?: boolean };

export function StarterIcon({ entry = 'design', size = 40, title, className, wide = false }: Props) {
  const key = ALIASES[entry] || entry;
  const label = title || key;
  const cover = COVER[key];
  const width = wide ? '100%' : size, height = wide ? undefined : size;
  if (cover) return <img className={className} src={cover} alt="" aria-label={label} style={{ width, height, aspectRatio: wide ? '10 / 7' : '1', objectFit: 'cover', borderRadius: Math.max(6, Math.round(size * 0.22)), display: 'block' }} />;
  const Glyph = GLYPH[key] || FileText;
  return <span className={className} role="img" aria-label={label} style={{ width, height, aspectRatio: wide ? '10 / 7' : '1', display: 'grid', placeItems: 'center', borderRadius: Math.max(6, Math.round(size * 0.22)), color: 'var(--foreground, #fff)', background: 'color-mix(in srgb, var(--primary, #397ff2) 22%, var(--card, #17191d))' }}><Glyph size={Math.round(size * 0.5)} strokeWidth={1.8} /></span>;
}
