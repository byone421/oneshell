import { create } from 'zustand';
import type { SshConnectionStatus, SshConnectionTestInput, SshSession } from '@/domain/entities/server';
import type { RemoteSessionHost } from '@/domain/entities/terminal';
import { createSshUseCases } from '@/application/use-cases/ssh';
import { errorMessage, isDesktop, sshGateway } from '@/infrastructure/api/ssh-api';
import { useConnectionHistoryStore } from './connection-history-store';
import { useTerminalStore } from './terminal-store';
import { useTransferStore } from './transfer-store';
import { useUploadStore } from './upload-store';
import { activeSessionHost, getSessionHostingPreference, saveSessionHostingPreference } from './session-hosting-preferences';

export const statusLabels: Record<SshConnectionStatus, string> = {
  connecting: '连接中', verifyingHost: '等待指纹确认', authenticating: '认证中', connected: '已连接', disconnected: '已断开', failed: '连接失败'
};
export const activeSession = (session: SshSession) => !['disconnected', 'failed'].includes(session.status);
const useCases = createSshUseCases(sshGateway);
let subscriptions = 0;
const quickConnections = new Set<string>();
const reconnecting = new Map<string, number>();
const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
const manualDisconnects = new Set<string>();
interface ReconnectPolicy { enabled: boolean; maxAttempts: number; baseDelayMs: number }
function readReconnectPolicy(): ReconnectPolicy {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem('oneshell-ssh-reconnect') ?? 'null');
    if (saved && typeof saved === 'object') {
      const value = saved as Partial<ReconnectPolicy>;
      return { enabled: value.enabled !== false, maxAttempts: Math.max(1, Math.min(20, Number(value.maxAttempts) || 5)), baseDelayMs: Math.max(500, Math.min(60000, Number(value.baseDelayMs) || 1500)) };
    }
  } catch { /* Use defaults when stored settings are invalid. */ }
  return { enabled: true, maxAttempts: 5, baseDelayMs: 1500 };
}
interface SshState {
  sessions: Record<string, SshSession>;
  error: string | null;
  ready: boolean;
  reconnectPolicy: ReconnectPolicy;
  accept: (session: SshSession) => void;
  initialize: () => Promise<() => void>;
  connect: (serverId: string, preferredTabId?: string, hostedSession?: RemoteSessionHost | null) => Promise<void>;
  reconnect: (sessionId: string) => Promise<void>;
  setReconnectPolicy: (policy: ReconnectPolicy) => void;
  testConnection: (input: SshConnectionTestInput) => Promise<boolean>;
  quickConnect: (serverId: string, title: string, preferredTabId?: string | null) => Promise<void>;
  disconnect: (id: string) => Promise<boolean>;
  confirm: (id: string, accept: boolean) => Promise<void>;
}
export const useSshStore = create<SshState>((set, get) => ({
  sessions: {}, error: null, ready: false, reconnectPolicy: readReconnectPolicy(),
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
    if (session.status === 'connected') {
      reconnecting.delete(session.sessionId);
      const timer = reconnectTimers.get(session.sessionId);
      if (timer) clearTimeout(timer);
      reconnectTimers.delete(session.sessionId);
    } else if (session.status === 'disconnected' && !manualDisconnects.has(session.sessionId) && get().reconnectPolicy.enabled && useTerminalStore.getState().tabs.some((tab) => tab.sessionId === session.sessionId)) {
      const attempts = reconnecting.get(session.sessionId) ?? 0;
      const policy = get().reconnectPolicy;
      if (attempts < policy.maxAttempts && !reconnectTimers.has(session.sessionId)) {
        reconnecting.set(session.sessionId, attempts + 1);
        const delay = Math.min(60000, policy.baseDelayMs * 2 ** attempts);
        reconnectTimers.set(session.sessionId, setTimeout(() => {
          reconnectTimers.delete(session.sessionId);
          void get().reconnect(session.sessionId);
        }, delay));
      }
    }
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
  connect: async (serverId, preferredTabId, hostedSession) => {
    const sessionId = crypto.randomUUID();
    const preference = hostedSession === undefined ? getSessionHostingPreference(serverId) : {
      enabled: hostedSession !== null,
      tool: hostedSession?.tool ?? getSessionHostingPreference(serverId).tool,
      name: hostedSession?.name ?? getSessionHostingPreference(serverId).name
    };
    if (hostedSession !== undefined) saveSessionHostingPreference(serverId, preference);
    const selectedHost = hostedSession === null ? undefined : hostedSession ?? activeSessionHost(serverId);
    set({ error: null });
    try {
      const session = await useCases.connect(serverId, sessionId);
      get().accept(session);
      if (preferredTabId && session.status === 'connected') {
        useTerminalStore.getState().replaceSession(preferredTabId, session.sessionId);
        const tab = useTerminalStore.getState().tabs.find((item) => item.id === preferredTabId);
        if (tab) useTerminalStore.setState((state) => ({ tabs: state.tabs.map((item) => item.id === preferredTabId ? { ...item, hostedSession: selectedHost } : item) }));
      }
      if (session.connectedAt != null) await useConnectionHistoryStore.getState().load();
    }
    catch (e) { set({ error: errorMessage(e) }); }
  },
  reconnect: async (sessionId) => {
    const previous = get().sessions[sessionId];
    if (!previous || previous.status === 'connected' || activeSession(previous)) return;
    const tab = useTerminalStore.getState().tabs.find((item) => item.sessionId === sessionId);
    const nextSessionId = crypto.randomUUID();
    try {
      const session = await useCases.connect(previous.serverId, nextSessionId);
      get().accept(session);
      if (session.status === 'connected') {
        if (tab) {
          useTerminalStore.getState().replaceSession(tab.id, session.sessionId);
        }
        reconnecting.delete(sessionId);
        const timer = reconnectTimers.get(sessionId);
        if (timer) clearTimeout(timer);
        reconnectTimers.delete(sessionId);
        await useConnectionHistoryStore.getState().load();
      } else if (session.status === 'failed' && (reconnecting.get(sessionId) ?? 0) < get().reconnectPolicy.maxAttempts) {
        const attempts = reconnecting.get(sessionId) ?? 0;
        const policy = get().reconnectPolicy;
        reconnecting.set(sessionId, attempts + 1);
        reconnectTimers.set(sessionId, setTimeout(() => { reconnectTimers.delete(sessionId); void get().reconnect(sessionId); }, Math.min(60000, policy.baseDelayMs * 2 ** attempts)));
      }
    } catch (error) {
      set({ error: errorMessage(error) });
      const attempts = reconnecting.get(sessionId) ?? 0;
      const policy = get().reconnectPolicy;
      if (policy.enabled && attempts < policy.maxAttempts && !reconnectTimers.has(sessionId)) {
        reconnecting.set(sessionId, attempts + 1);
        reconnectTimers.set(sessionId, setTimeout(() => { reconnectTimers.delete(sessionId); void get().reconnect(sessionId); }, Math.min(60000, policy.baseDelayMs * 2 ** attempts)));
      }
    }
  },
  setReconnectPolicy: (policy) => {
    const next = { ...policy, maxAttempts: Math.max(1, Math.min(20, policy.maxAttempts)), baseDelayMs: Math.max(500, Math.min(60000, policy.baseDelayMs)) };
    try { localStorage.setItem('oneshell-ssh-reconnect', JSON.stringify(next)); } catch { /* Keep the in-memory preference. */ }
    set({ reconnectPolicy: next });
  },
  testConnection: async (input) => {
    try { return await useCases.testConnection(input); }
    catch (e) { throw new Error(errorMessage(e)); }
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
    manualDisconnects.add(id);
    const timer = reconnectTimers.get(id);
    if (timer) clearTimeout(timer);
    reconnectTimers.delete(id);
    reconnecting.delete(id);
    try {
      await useCases.disconnect(id);
      try { get().accept(await useCases.getStatus(id)); }
      catch (e) { set({ error: errorMessage(e) }); }
      return true;
    } catch (e) { set({ error: errorMessage(e) }); return false; }
    finally { manualDisconnects.delete(id); }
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
