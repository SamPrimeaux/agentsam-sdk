import { createRoot } from 'react-dom/client';
import { DesignCanvasApp } from './DesignCanvasApp';

const mount = document.getElementById('app');
if (!mount) throw new Error('PrimeTech mount missing');

// Standalone boot: use the PrimeTech backend when one is serving this page (documents persist to disk
// and can be shared across browsers); otherwise keep documents in this browser.
async function hasBackend(): Promise<boolean> {
  try {
    const response = await fetch('/api/primetech/health', { headers: { accept: 'application/json' } });
    if (!response.ok) return false;
    const body = await response.json() as { ok?: boolean };
    return body.ok === true;
  } catch { return false; }
}

hasBackend().then((hosted) => createRoot(mount).render(<DesignCanvasApp storage={hosted ? 'hosted' : 'local'}/>));
