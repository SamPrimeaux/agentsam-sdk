// Outlined text helpers shared by boards and sheets: real vector paths, no dependence on installed fonts.
const esc = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

export function textWidth(font, text, size, letterSpacing = 0) {
  return font.getAdvanceWidth(text, size, { kerning: true, letterSpacing });
}

export function assertGlyphs(font, text, where) {
  const missing = [...new Set([...String(text)].filter(char => char.trim() && font.charToGlyph(char).index === 0))];
  if (missing.length) {
    const error = new Error(`font_missing_glyphs:${missing.join('')}${where ? `:${where}` : ''}`);
    error.code = 'font_missing_glyphs';
    throw error;
  }
}

/** One line of text as a filled path. `y` is the baseline; `anchor` is start, middle or end. */
export function textPath(font, text, { x, y, size, fill, anchor = 'start', letterSpacing = 0, opacity = null } = {}) {
  const value = String(text);
  if (!value.trim()) return '';
  assertGlyphs(font, value);
  const width = textWidth(font, value, size, letterSpacing);
  const left = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
  const d = font.getPath(value, left, y, size, { kerning: true, letterSpacing }).toPathData(1);
  return `<path d="${d}" fill="${esc(fill)}"${opacity != null ? ` opacity="${opacity}"` : ''}/>`;
}

export function wrapLines(font, text, size, maxWidth, maxLines = 6) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (textWidth(font, candidate, size) <= maxWidth || !line) line = candidate;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length > 1 && textWidth(font, `${last}…`, size) > maxWidth) last = last.slice(0, -1);
    kept[maxLines - 1] = `${last.replace(/[\s.,;:]+$/, '')}…`;
    return kept;
  }
  return lines;
}
