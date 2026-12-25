// Read-only access to the packaged design sources for AgentSam and for people
// at a terminal. `brief` boils one design down to what is needed to rebuild it
// (copy, colours, fonts, images, links, tokens) without the markup noise.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('../', import.meta.url));
export const sourcesRoot = () => {
  const built = resolve(app, 'dist/sources');
  return existsSync(resolve(built, 'manifest.json')) ? built : resolve(app, 'public/sources');
};

export async function manifest(root = sourcesRoot()) {
  return JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8'));
}

const keyOf = (board) => board.family + '/' + board.filename;
const summary = (board) => ({ id: board.id, title: board.title, family: board.family, category: board.category, file: keyOf(board), width: board.width, height: board.height, interactive: Boolean(board.interactive) });

export async function listSources({ family, category, query } = {}, root = sourcesRoot()) {
  const needle = query ? String(query).toLowerCase() : '';
  return (await manifest(root)).boards
    .filter((board) => (!family || board.family === family) && (!category || board.category === category)
      && (!needle || (board.title + ' ' + board.filename + ' ' + board.category).toLowerCase().includes(needle)))
    .map(summary);
}

export async function findSource(ref, root = sourcesRoot()) {
  const boards = (await manifest(root)).boards;
  const board = boards.find((candidate) => candidate.id === ref || keyOf(candidate) === ref);
  if (!board) throw new Error('No design source matches "' + ref + '". Run: sources list --query <words>');
  return board;
}

export async function readSource(ref, root = sourcesRoot()) {
  const board = await findSource(ref, root);
  const html = await readFile(resolve(root, board.family, board.filename), 'utf8');
  return { board: summary(board), sha256: createHash('sha256').update(html).digest('hex'), html };
}

const decode = (text) => text.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
const squash = (text) => decode(text).replace(/\s+/g, ' ').trim();
const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'a', 'button', 'li', 'label', 'small', 'strong', 'em', 'span', 'div', 'td', 'th', 'figcaption', 'summary']);
const VOID = new Set(['br', 'img', 'input', 'meta', 'link', 'hr', 'source', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon']);

function strip(html) {
  return html.replace(/<!--[\s\S]*?-->/g, '').replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '').replace(/<svg\b[\s\S]*?<\/svg>/gi, '<svg></svg>');
}

/** Visible copy in reading order: one entry per element that directly holds text. */
export function extractCopy(html) {
  const out = [];
  const stack = [];
  for (const match of strip(html).matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g)) {
    if (match[4] !== undefined) {
      const text = squash(match[4]);
      const owner = [...stack].reverse().find((tag) => TEXT_TAGS.has(tag));
      if (text && owner && out.at(-1)?.text !== text) out.push({ tag: owner, text });
      continue;
    }
    const tag = match[2].toLowerCase();
    if (match[1]) { const at = stack.lastIndexOf(tag); if (at >= 0) stack.length = at; continue; }
    if (!VOID.has(tag) && !/\/\s*$/.test(match[3])) stack.push(tag);
  }
  return out;
}

const count = (values) => Object.entries(values.reduce((acc, value) => ({ ...acc, [value]: (acc[value] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);

export function briefFromHtml(html, board, sha256) {
  const body = html.replace(/<!--[\s\S]*?-->/g, '');
  const styles = [...body.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n') + '\n' + [...body.matchAll(/\sstyle="([^"]*)"/gi)].map((m) => m[1]).join('\n');
  const colours = count([...styles.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/g)].map((m) => m[0].toLowerCase()));
  const fonts = count([...styles.matchAll(/font-family\s*:\s*([^;}"]+)/gi)].map((m) => m[1].trim().replace(/\s+/g, ' ')));
  const vars = [...new Set([...styles.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]))];
  const tokenBlock = /<style\b[^>]*\bdata-dc-design-system-vars\b[^>]*>([\s\S]*?)<\/style>/i.exec(body)?.[1] || '';
  const tokens = Object.fromEntries([...tokenBlock.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)].map((m) => [m[1], m[2].trim()]));
  const images = [...new Set([...body.matchAll(/<(?:img|source|video)\b[^>]*\bsrc="([^"]+)"/gi)].map((m) => m[1]).concat([...styles.matchAll(/url\(\s*['"]?([^'")]+)/g)].map((m) => m[1])))];
  const links = [...body.matchAll(/<a\b[^>]*\bhref="([^"]*)"[^>]*>/gi)].map((m) => m[1]);
  return {
    schema: 'agentsam.design-brief.v1',
    design: board,
    source: { ref: 'design-canvas:' + board.file, sha256 },
    canvas: { width: board.width, height: board.height, note: 'Source artboards are fixed-size mockups; rebuild flowing layouts with flex/grid for a CMS section.' },
    copy: extractCopy(html),
    colours: colours.slice(0, 16).map(([value, uses]) => ({ value, uses })),
    fonts: fonts.slice(0, 6).map(([value, uses]) => ({ value, uses })),
    designTokens: tokens,
    tokenReferences: vars,
    images,
    links,
    hasScripts: /<script\b(?![^>]*\bsrc=)[^>]*>/i.test(body),
    useWith: [
      'cms: node apps/ecommerce-cms-agentsam/bin/section.mjs contract   (what a CMS section may contain)',
      'cms: node apps/ecommerce-cms-agentsam/bin/section.mjs check <record.json>   (the CMS acceptance check)',
      'cms: pass source.ref as provenance.source_ref when the record is accepted',
    ],
  };
}

export async function briefSource(ref, root = sourcesRoot()) {
  const { board, sha256, html } = await readSource(ref, root);
  return briefFromHtml(html, { ...board }, sha256);
}
