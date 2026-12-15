import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('AgentSam hosted breadcrumbs stay beside the hamburger instead of drifting into it', () => {
  const css = read('../frontend/agentsam/shell.css');
  assert.match(css, /#agentsam-console-leading-slot:not\(:empty\)[^}]+--agentsam-leading-clearance/s);
  assert.match(css, /--agentsam-leading-clearance:\s*50px/);
  assert.match(css, /#agentsam-console-leading-slot:not\(:empty\)[^}]*margin-right:auto/s);
  assert.match(css, /justify-content:flex-start/);
});

test('Side Stage shrinks Home at desktop and tablet widths before using a phone overlay', () => {
  const css = read('../frontend/agentsam/platform-console.css');
  const shell = read('../frontend/agentsam/AgentSamShell.tsx');
  assert.match(css, /\.platform-console-stage\s*>\s*:is\(\.agentsam-route,\.agentsam-code-route\)\s*\{[^}]*flex:\s*1\s+1\s+0%/s);
  assert.match(css, /\.platform-console-stage\s*\{[^}]*display:\s*flex[^}]*flex:\s*1\s+1\s+0%[^}]*min-height:\s*0[^}]*container-name:\s*studio-stage[^}]*container-type:\s*inline-size/s);
  assert.match(css, /\.agentsam-route\s*>\s*iframe\s*\{[^}]*width:\s*100%/s);
  assert.match(css, /@container studio-stage \(max-width:\s*760px\)[\s\S]*\.platform-console-assistant\s*\{\s*position:\s*absolute/);
  assert.match(css, /@media \(min-width:761px\)[\s\S]*data-code-context="true"[\s\S]*position:\s*relative/);
  assert.match(shell, /<iframe[^>]*title="AgentSam admin home"[^>]*src="\/ecommerce-cms-agentsam\/admin\/home\.html\?__agentsamEmbedded=1"/s);
});

test('standalone AgentSam shell owns a full-height horizontal viewport at every width', () => {
  const css = read('../frontend/agentsam/platform-console.css');
  assert.match(css, /\/\* The standalone Local Studio shell owns the viewport[\s\S]*?\*\/\s*\.agentsam-shell\[data-agentsam-app-shell="local-studio"\]\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*row/s);
  assert.match(css, /\.agentsam-shell\[data-agentsam-app-shell="local-studio"\]:not\(\[data-embedded\]\)\s*\{[^}]*height:\s*100dvh[^}]*max-height:\s*100dvh[^}]*overflow:\s*hidden/s);
  assert.match(css, /\.agentsam-shell\[data-agentsam-app-shell="local-studio"\]:not\(\[data-embedded\]\)\s*>\s*\.agentsam-main\s*\{[^}]*height:\s*100%[^}]*min-height:\s*0/s);
  assert.match(css, /@media \(max-width: 900px\)\s*\{\s*\.platform-console-stage:has\(> \.agentsam-route > \.agentsam-embedded-home-frame\)/);
});

test('Local Studio marks hosted Ecommerce routes so the packaged app does not mount a second global shell', () => {
  const host = read('../frontend/src/routes/(apps)/admin/apps/ecommerce-cms-agentsam.tsx');
  assert.match(host, /resolved\.searchParams\.set\('__agentsamEmbedded',\s*'1'\)/);
  assert.match(host, /data-agentsam-installed-app="ecommerce-cms-agentsam"/);
});
