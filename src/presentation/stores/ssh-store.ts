import { create } from 'zustand';
import type { SshConnectionStatus, SshSession } from '@/domain/entities/server';
import { createSshUseCases } from '@/application/use-cases/ssh';
import { errorMessage, isDesktop, sshGateway } from '@/infrastructure/api/ssh-api';
import { useConnectionHistoryStore } from './connection-history-store';
import { useTerminalStore } from './terminal-store';
import { useTransferStore } from './transfer-store';
import { useUploadStore } from './upload-store';

export const statusLabels: Record<SshConnectionStatus, string> = {
  connecting: '连接中', verifyingHost: '等待指纹确认', authenticating: '认证中', connected: '已连接', disconnected: '已断开', failed: '连接失败'
};
export const activeSession = (session: SshSession) => !['disconnected', 'failed'].includes(session.status);
const useCases = createSshUseCases(sshGateway);
let subscriptions = 0;
const quickConnections = new Set<string>();
interface SshState {
  sessions: Record<string, SshSession>;
  error: string | null;
  ready: boolean;
  accept: (session: SshSession) => void;
  initialize: () => Promise<() => void>;
  connect: (serverId: string) => Promise<void>;
  quickConnect: (serverId: string, title: string, preferredTabId?: string | null) => Promise<void>;
  disconnect: (id: string) => Promise<void>;
  confirm: (id: string, accept: boolean) => Promise<void>;
}
export const useSshStore = create<SshState>((set, get) => ({
  sessions: {}, error: null, ready: false,
  accept: (session) => {
    const current = get().sessions[session.sessionId];
    if (current && session.revision <= current.revision) return;
    if (current && !activeSession(current) && activeSession(session)) return;
    if (!activeSession(session)) {
      useTransferStore.getState().clearSession(session.sessionId);
      useUploadStore.getState().clearSession(session.sessionId);
    }
    const sessions = { ...get().sessions, [session.sessionId]: session };
    const closed = Object.values(sessions).filter((item) => !activeSession(item)).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    for (const old of closed.slice(100)) delete sessions[old.sessionId];
    set({ sessions });
  },
  initialize: async () => {
    if (!isDesktop()) return () => {};
    const stop = await useCases.subscribe(get().accept);
    try { (await useCases.list()).forEach(get().accept); subscriptions += 1; set({ ready: true }); }
    catch (e) { stop(); throw e; }
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true; stop(); subscriptions -= 1;
      set({ ready: subscriptions > 0 });
    };
  },
  connect: async (serverId) => {
    const sessionId = crypto.randomUUID();
    set({ error: null });
    try {
      const session = await useCases.connect(serverId, sessionId);
      get().accept(session);
      if (session.connectedAt != null) await useConnectionHistoryStore.getState().load();
    }
    catch (e) { set({ error: errorMessage(e) }); }
  },
  quickConnect: async (serverId, title, preferredTabId) => {
    const sessions = Object.values(get().sessions).filter((session) => session.serverId === serverId);
    const terminal = useTerminalStore.getState();
    const tabs = terminal.tabs.filter((tab) => tab.serverId === serverId && sessions.some((session) => session.sessionId === tab.sessionId && session.status === 'connected'));
    const tab = tabs.find((item) => item.id === (preferredTabId ?? terminal.activeId)) ?? tabs[0];
    const connected = sessions.find((session) => session.status === 'connected');
    if (tab) { terminal.select(tab.id); return; }
    if (connected) { terminal.focusSession(connected.sessionId, serverId, title); return; }
    terminal.select(null);
    if (quickConnections.has(serverId) || sessions.some(activeSession)) return;
    quickConnections.add(serverId);
    try { await get().connect(serverId); }
    finally { quickConnections.delete(serverId); }
  },
  disconnect: async (id) => {
    try { await useCases.disconnect(id); get().accept(await useCases.getStatus(id)); }
    catch (e) { set({ error: errorMessage(e) }); }
  },
  confirm: async (id, accept) => {
    try {
      const session = await useCases.confirmHost(id, accept);
      get().accept(session);
      if (session.connectedAt != null) await useConnectionHistoryStore.getState().load();
    }
    catch (e) { set({ error: errorMessage(e) }); }
  }
}));
