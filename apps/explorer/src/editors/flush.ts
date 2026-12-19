/**
 * Pending edits that apply on leaving a field (text fields on blur, the JSON
 * editor on blur or Ctrl+Enter). Saving flushes them first, so Ctrl+S while
 * typing saves what is on screen.
 */
const flushers = new Set<() => void>();

export function onFlush(flush: () => void): () => void {
  flushers.add(flush);
  return () => flushers.delete(flush);
}

export function flushEdits(): void {
  // Text fields commit in their blur handler, which runs synchronously here.
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) active.blur();
  for (const flush of flushers) flush();
}
