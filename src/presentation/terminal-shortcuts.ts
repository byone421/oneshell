export type TerminalShortcut = 'new' | 'close' | 'next' | 'files' | 'monitor' | 'fullscreen';
export function terminalShortcut(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'isComposing'>, editing: boolean): TerminalShortcut | null {
  if (event.isComposing || event.altKey || editing) return null;
  if (event.key === 'F11') return 'fullscreen';
  if (!event.ctrlKey && !event.metaKey) return null;
  const key = event.key.toLowerCase();
  if (key === 't' && event.shiftKey) return 'new';
  if (key === 'w' && !event.shiftKey) return 'close';
  if (key === 'tab' && !event.shiftKey) return 'next';
  if (key === 'f' && event.shiftKey) return 'files';
  if (key === 'm' && event.shiftKey) return 'monitor';
  return null;
}
