import { create } from 'zustand';

export type SftpPosition = 'right' | 'bottom' | 'window';
export type SftpPaneView = 'both' | 'remote' | 'local';
function readPosition(): SftpPosition {
  try {
    const value = localStorage.getItem('oneshell-sftp-position');
    return value === 'bottom' || value === 'window' ? value : 'right';
  } catch { return 'right'; }
}
export const useSftpSettings = create<{
  position: SftpPosition;
  setPosition: (position: SftpPosition) => void;
  paneView: SftpPaneView;
  cyclePaneView: () => void;
}>((set) => ({
  position: readPosition(),
  paneView: 'both',
  cyclePaneView: () => set((state) => ({
    paneView: state.paneView === 'both' ? 'remote' : state.paneView === 'remote' ? 'local' : 'both'
  })),
  setPosition(position) {
    try { localStorage.setItem('oneshell-sftp-position', position); }
    catch { /* Keep the current layout usable when storage is unavailable. */ }
    set({ position });
  }
}));
