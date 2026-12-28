/**
 * Source-type helpers for AgentSam repository intelligence.
 *
 * Extensions come from the canonical source-types.v2 catalog shipped by
 * @inneranimalmedia/agentsam-contracts. Do not list extensions here. PROFILES only
 * says which catalog formats repository intelligence reads, under which stored id,
 * and whether they feed knowledge ingest or AST parsing.
 */
import path from 'node:path';
import catalog from '@inneranimalmedia/agentsam-contracts/source-types/catalog' with { type: 'json' };

const PROFILES = [
  { id: 'javascript', label: 'JavaScript', kind: 'code', formats: ['code.javascript'], knowledge: true, ast: true },
  { id: 'typescript', label: 'TypeScript', kind: 'code', formats: ['code.typescript'], knowledge: true, ast: true },
  { id: 'rust', label: 'Rust', kind: 'code', formats: ['code.rust'], knowledge: true },
  { id: 'python', label: 'Python', kind: 'code', formats: ['code.python'], knowledge: true },
  { id: 'go', label: 'Go', kind: 'code', formats: ['code.go'], knowledge: true },
  { id: 'java', label: 'Java', kind: 'code', formats: ['code.java'] },
  { id: 'kotlin', label: 'Kotlin', kind: 'code', formats: ['code.kotlin'] },
  { id: 'swift', label: 'Swift', kind: 'code', formats: ['code.swift'], knowledge: true },
  { id: 'c', label: 'C', kind: 'code', formats: ['code.c', 'code.c-header'] },
  { id: 'cpp', label: 'C++', kind: 'code', formats: ['code.cpp', 'code.cpp-header'] },
  { id: 'csharp', label: 'C#', kind: 'code', formats: ['code.csharp'] },
  { id: 'ruby', label: 'Ruby', kind: 'code', formats: ['code.ruby'] },
  { id: 'php', label: 'PHP', kind: 'code', formats: ['code.php'] },
  { id: 'sql', label: 'SQL', kind: 'code', formats: ['code.sql'], knowledge: true },
  { id: 'shell', label: 'Shell', kind: 'code', formats: ['code.shell'] },
  { id: 'yaml', label: 'YAML', kind: 'code', formats: ['data.yaml'] },
  { id: 'toml', label: 'TOML', kind: 'code', formats: ['data.toml'] },
  { id: 'vue', label: 'Vue', kind: 'code', formats: ['code.vue'] },
  { id: 'svelte', label: 'Svelte', kind: 'code', formats: ['code.svelte'] },
  { id: 'markdown', label: 'Markdown', kind: 'document', formats: ['document.markdown'], knowledge: true },
  { id: 'json', label: 'JSON', kind: 'document', formats: ['data.json'], knowledge: true },
  { id: 'html', label: 'HTML', kind: 'document', formats: ['document.html'] },
  { id: 'css', label: 'CSS', kind: 'document', formats: ['code.css', 'code.scss'] },
  { id: 'text', label: 'Text', kind: 'document', formats: ['document.plain-text'] },
  { id: 'xml', label: 'XML', kind: 'document', formats: ['data.xml'] },
  { id: 'csv', label: 'CSV', kind: 'document', formats: ['data.csv'] },
];

const CATALOG_FORMATS = new Map(catalog.formats.map((format) => [format.id, format]));

function extensionsFor(formatId) {
  const format = CATALOG_FORMATS.get(formatId);
  if (!format) throw new Error('unknown_source_format:' + formatId);
  return format.extensions;
}

export const SOURCE_TYPES = Object.freeze(
  PROFILES.map((profile) => Object.freeze({
    ...profile,
    formats: Object.freeze([...profile.formats]),
    extensions: Object.freeze(profile.formats.flatMap(extensionsFor)),
  })),
);

const BY_EXTENSION = new Map(
  SOURCE_TYPES.flatMap((definition) => definition.extensions.map((extension) => [extension, definition])),
);

export function normalizeSourceExtension(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return '';
  return raw.startsWith('.') ? raw : '.' + raw;
}

export function sourceTypeForExtension(value) {
  return BY_EXTENSION.get(normalizeSourceExtension(value)) || null;
}

export function sourceTypeForPath(filePath) {
  const lower = String(filePath || '').toLowerCase();
  if (lower.endsWith('.d.ts')) return sourceTypeForExtension('.ts');
  return sourceTypeForExtension(path.posix.extname(lower));
}

export function sourceLanguageForExtension(value) {
  return sourceTypeForExtension(value)?.label || null;
}

export function sourceLanguageIdForExtension(value) {
  return sourceTypeForExtension(value)?.id || null;
}

export function isCodeSourceExtension(value) {
  return sourceTypeForExtension(value)?.kind === 'code';
}

export function isDocumentSourceExtension(value) {
  return sourceTypeForExtension(value)?.kind === 'document';
}

export function isKnowledgeSourceExtension(value) {
  return sourceTypeForExtension(value)?.knowledge === true;
}

export function isKnowledgeSourcePath(filePath) {
  return sourceTypeForPath(filePath)?.knowledge === true;
}

export function isAstSourceExtension(value) {
  return sourceTypeForExtension(value)?.ast === true;
}
