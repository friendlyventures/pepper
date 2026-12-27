// Chromium ignores cursor on ::selection. Only measure the hovered message,
// even if the selection spans many rows. Keep native selection and copy intact.
function highlightedText(list: HTMLElement, selection: Selection, x: number, y: number) {
  const text = document.elementFromPoint(x, y)?.closest('.chat-text:not(.chat-large-emoji)');
  if (!text || !list.contains(text) || !selection.containsNode(text, true)) return;

  const range = selection.getRangeAt(0).cloneRange();
  if (!text.contains(range.startContainer)) range.setStart(text, 0);
  if (!text.contains(range.endContainer)) range.setEnd(text, text.childNodes.length);
  for (const rect of range.getClientRects()) {
    if (x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) return text;
  }
}

export function trackTextCursor(list: HTMLElement) {
  const selection = window.getSelection();
  let active: Element | undefined;
  let x: number | undefined;
  let y: number;
  function refresh() {
    const next = x !== undefined && selection && !selection.isCollapsed
      ? highlightedText(list, selection, x, y) : undefined;
    if (active === next) return;
    active?.removeAttribute('data-selected-cursor');
    next?.setAttribute('data-selected-cursor', '');
    active = next;
  }
  function move(event: PointerEvent) {
    if (event.pointerType === 'touch') return;
    x = event.clientX;
    y = event.clientY;
    refresh();
  }
  function leave() {
    x = undefined;
    refresh();
  }

  const controller = new AbortController();
  const { signal } = controller;
  list.addEventListener('pointerover', move, { signal });
  list.addEventListener('pointermove', move, { signal });
  list.addEventListener('pointerleave', leave, { signal });
  list.addEventListener('pointercancel', leave, { signal });
  list.addEventListener('scroll', refresh, { signal });
  window.addEventListener('resize', refresh, { signal });
  window.addEventListener('focus', refresh, { signal });
  document.addEventListener('selectionchange', refresh, { signal });
  return () => {
    controller.abort();
    leave();
  };
}
