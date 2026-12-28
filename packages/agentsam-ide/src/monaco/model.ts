/** Runtime-neutral Monaco document contract. A model is not a filesystem. */

export type IdeDocumentUri = string;

export type IdeDocument = {
  uri: IdeDocumentUri;
  path: string;
  languageId: string;
  version: number;
  text: string;
};

export type MonacoHostOptions = {
  themeId?: string;
  readOnly?: boolean;
  /** When true, attach LSP via agentsam-ide/lsp once agentsamd handshake succeeds. */
  enableLsp?: boolean;
};

/** The one path-to-Monaco-language table; hosts import it instead of keeping their own. */
const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', jsonc: 'json', webmanifest: 'json',
  html: 'html', htm: 'html', css: 'css', scss: 'scss', less: 'less', liquid: 'liquid',
  xml: 'xml', svg: 'xml', plist: 'xml',
  md: 'markdown', markdown: 'markdown', mdx: 'mdx',
  yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', env: 'ini',
  sh: 'shell', bash: 'shell', zsh: 'shell', ps1: 'powershell',
  sql: 'sql', graphql: 'graphql', gql: 'graphql', proto: 'proto', tf: 'hcl',
  py: 'python', rb: 'ruby', php: 'php', lua: 'lua',
  go: 'go', rs: 'rust', swift: 'swift', kt: 'kotlin', kts: 'kotlin', java: 'java',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', hpp: 'cpp', cs: 'csharp',
  dockerfile: 'dockerfile',
};

export function languageIdFromPath(path: string): string {
  const name = path.toLowerCase().split('/').pop() ?? '';
  if (name === 'dockerfile' || name.startsWith('dockerfile.')) return 'dockerfile';
  if (name === '.env' || name.startsWith('.env.') || name.startsWith('.dev.vars')) return 'ini';
  if (name === '.zshrc' || name === '.bashrc' || name === '.zprofile' || name === '.profile') return 'shell';
  return LANGUAGE_BY_EXTENSION[name.slice(name.lastIndexOf('.') + 1)] ?? 'plaintext';
}

export function createDocument(path: string, text: string, version = 1): IdeDocument {
  return {
    uri: path.startsWith('file:') ? path : `file://${path}`,
    path,
    languageId: languageIdFromPath(path),
    version,
    text,
  };
}
