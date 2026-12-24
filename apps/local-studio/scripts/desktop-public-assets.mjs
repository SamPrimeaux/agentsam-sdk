import { cpSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// Hosted documentation and marketing pages belong to the website Worker,
// not to the offline desktop artifact. Keep app-owned runtime assets intact.
const HOSTED_ONLY = new Set(['site', 'docs', 'learn', 'privacy', 'terms', '.gitignore']);

export function stageDesktopPublicAssets(source, output) {
  mkdirSync(output, { recursive: true });
  for (const entry of readdirSync(source)) {
    if (HOSTED_ONLY.has(entry)) continue;
    // Generated Vite assets take precedence over public mirrors.
    cpSync(join(source, entry), join(output, entry), { recursive: true, force: false });
  }
  assertDesktopPublicBoundary(output);
}

export function assertDesktopPublicBoundary(output) {
  for (const entry of HOSTED_ONLY) {
    if (existsSync(join(output, entry))) {
      throw new Error('Desktop artifact contains hosted-only asset: ' + entry);
    }
  }
}
