/** A narrowly scoped handoff: only an ordinary text selection on the top-level page.
 * Do not export selected form values or content from editable fields. */
export function readPageSelection(expectedOrigin: string): string {
  if (location.origin !== expectedOrigin) throw new Error('origin_not_granted');
  const selection = window.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return '';
  const range = selection.getRangeAt(0);
  const parent = range.commonAncestorContainer instanceof Element
    ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  const protectedSelector = 'input,textarea,select,form,[contenteditable],[role="textbox"],iframe,object,embed';
  if (!parent || parent.closest(protectedSelector) || Array.from(parent.querySelectorAll(protectedSelector)).some(el => range.intersectsNode(el))) return '';
  return selection.toString().slice(0, 4000);
}
