export function documentPreviewFormat(name: string, mimeType: string): 'markdown' | 'text' | null {
  const mime = mimeType.toLowerCase().split(';', 1)[0]?.trim();
  if (/\.(md|markdown|mdx)$/i.test(name) || mime === 'text/markdown') return 'markdown';
  if (/\.(txt|text)$/i.test(name) || mime === 'text/plain') return 'text';
  return null;
}

export function isCompactPreviewKind(kind: string | undefined) {
  return kind === 'companion' || kind === 'document-preview';
}
