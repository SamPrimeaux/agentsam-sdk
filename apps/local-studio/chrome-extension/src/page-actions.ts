import type { BrowserAction, BrowserActionData } from '../../../../packages/agentsam-browser-surface/src/actions.js';

/** Packaged isolated-world operation. No closure, eval, remote scripts, or ambient storage.
 * The caller must validate the action and authorize the tab/origin. */
export function executePageAction(action: BrowserAction, expectedOrigin: string): BrowserActionData {
  if (location.origin !== expectedOrigin) throw new Error('origin_not_granted');
  const limit = 100000;
  const excluded = 'input,textarea,select,option,form,[contenteditable],[role="textbox"],[aria-hidden="true"],[hidden],script,style,noscript,template,iframe,object,embed';
  const sensitive = 'input[type="password"],input[type="hidden"],input[type="file"],[autocomplete*="password" i],[autocomplete*="cc-" i],[autocomplete*="one-time-code" i],[autocomplete*="transaction-" i],[name*="password" i],[name*="cardnumber" i],[name*="cvc" i],[name*="cvv" i],[id*="password" i],[id*="cardnumber" i],[id*="cvc" i],[id*="cvv" i]';
  function target(selector: string): Element {
    const el = document.querySelector(selector);
    if (!el || !el.isConnected) throw new Error('element_not_found');
    if (el.closest(sensitive) || el.querySelector(sensitive)) throw new Error('sensitive_field');
    if (el.closest('[hidden],[aria-hidden="true"],iframe') || !el.getClientRects().length) throw new Error('element_not_found');
    return el;
  }
  if (action.kind === 'read') {
    const root = action.selector ? target(action.selector) : document.body;
    if (!root || root.closest(excluded)) throw new Error('sensitive_field');
    // Only visible text nodes, not attributes, live field values, storage or HTML.
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let text = '';
    while (walker.nextNode() && text.length < limit) {
      const node = walker.currentNode;
      const parent = node.parentElement;
      if (!parent || parent.closest(excluded) || !parent.getClientRects().length) continue;
      const styles = getComputedStyle(parent);
      if (styles.visibility !== 'visible' || styles.display === 'none') continue;
      const chunk = (node.textContent || '').trim();
      if (chunk) text += chunk.slice(0, limit - text.length) + '\n';
    }
    // Strip transient URL query and fragment from page context.
    return { kind: 'page', url: location.origin + location.pathname, title: document.title.slice(0, 1024), text: text.slice(0, limit) };
  }
  if (action.kind === 'scroll') {
    window.scrollBy({ top: action.deltaY, left: action.deltaX || 0, behavior: 'instant' });
    return { kind: 'interaction', performed: true };
  }
  if (action.kind === 'click') {
    const el = target(action.selector);
    // Do not click submit controls for forms containing protected fields.
    const form = el.closest('form');
    if (form?.querySelector(sensitive)) throw new Error('sensitive_field');
    if (!(el instanceof HTMLElement) || el.matches('input[type="file"]')) throw new Error('unsupported');
    el.click();
    return { kind: 'interaction', performed: true };
  }
  if (action.kind === 'type') {
    const el = target(action.selector);
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || el.disabled || el.readOnly) throw new Error('unsupported');
    if (el instanceof HTMLInputElement && !['text','search','email','url','tel'].includes(el.type)) throw new Error('sensitive_field');
    if (el.closest('form')?.querySelector(sensitive)) throw new Error('sensitive_field');
    // Controlled input setter rather than arbitrary page script.
    const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, action.value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { kind: 'interaction', performed: true };
  }
  if (action.kind === 'select') {
    const el = target(action.selector);
    if (!(el instanceof HTMLSelectElement) || el.disabled || !Array.from(el.options).some(o => o.value === action.value && !o.disabled)) throw new Error('unsupported');
    if (el.closest('form')?.querySelector(sensitive)) throw new Error('sensitive_field');
    el.value = action.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { kind: 'interaction', performed: true };
  }
  throw new Error('unsupported');
}
