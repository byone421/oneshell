import { create } from 'zustand';
import type { RemoteSessionHost, TerminalTab } from '@/domain/entities/terminal';

interface TerminalState {
  tabs: TerminalTab[];
  activeId: string | null;
  open: (sessionId: string, serverId: string, title: string, kind?: 'ssh' | 'local', localShell?: TerminalTab['localShell'], hostedSession?: RemoteSessionHost) => void;
  focusSession: (sessionId: string, serverId: string, title: string) => void;
  select: (id: string | null) => void;
  rename: (id: string, title: string) => void;
  remove: (id: string) => void;
  replaceSession: (tabId: string, sessionId: string) => void;
  replaceDisconnectedSession: (sessionId: string, serverId: string, title: string) => string | null;
  next: () => void;
}
export const useTerminalStore = create<TerminalState>((set, get) => ({
  tabs: [], activeId: null,
  open: (sessionId, serverId, title, kind = 'ssh', localShell, hostedSession) => {
    const tab = { id: crypto.randomUUID(), sessionId, serverId, title, kind, localShell, hostedSession };
    set((s) => ({ tabs: [...s.tabs, tab], activeId: tab.id }));
  },
  focusSession: (sessionId, serverId, title) => {
    const { tabs, select, open } = get();
    const tab = tabs.find((tab) => tab.sessionId === sessionId);
    if (tab) select(tab.id);
    else open(sessionId, serverId, title);
  },
  select: (activeId) => set({ activeId }),
  rename: (id, title) => set((s) => ({ tabs: s.tabs.map((tab) => tab.id === id ? { ...tab, title } : tab) })),
  remove: (id) => set((s) => {
    const index = s.tabs.findIndex((tab) => tab.id === id);
    const tabs = s.tabs.filter((tab) => tab.id !== id);
    const activeId = s.activeId === id ? tabs[Math.min(index, tabs.length - 1)]?.id ?? null : s.activeId;
    return { tabs, activeId };
  }),
  replaceSession: (tabId, sessionId) => set((s) => ({ tabs: s.tabs.map((tab) => tab.id === tabId ? { ...tab, sessionId } : tab) })),
  replaceDisconnectedSession: (sessionId, serverId, title) => {
    const state = get();
    const tab = state.tabs.find((item) => item.kind === 'ssh' && item.serverId === serverId);
    if (!tab) return null;
    state.replaceSession(tab.id, sessionId);
    state.rename(tab.id, title);
    return tab.id;
  },
  next: () => set((s) => ({ activeId: s.tabs.length ? s.tabs[(s.tabs.findIndex((tab) => tab.id === s.activeId) + 1) % s.tabs.length].id : null }))
}));
