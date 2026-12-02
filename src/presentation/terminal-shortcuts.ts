export type TerminalShortcut = 'new' | 'close' | 'next' | 'files' | 'monitor' | 'fullscreen';
export function terminalShortcut(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'isComposing'>, editing: boolean): TerminalShortcut | null {
  if (event.isComposing || event.altKey) return null;
  const key = event.key.toLowerCase();
  const commandModifier = event.ctrlKey || event.metaKey;
  if (commandModifier && key === 't' && event.shiftKey) return 'new';
  if (editing) return null;
  if (event.key === 'F11') return 'fullscreen';
  if (!commandModifier) return null;
  if (key === 'w' && !event.shiftKey) return 'close';
  if (key === 'tab' && !event.shiftKey) return 'next';
  if (key === 'f' && event.shiftKey) return 'files';
  if (key === 'm' && event.shiftKey) return 'monitor';
  return null;
}
