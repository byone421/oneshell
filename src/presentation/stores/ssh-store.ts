import { create } from 'zustand';
import type { SshConnectionStatus, SshSession } from '@/domain/entities/server';
import { createSshUseCases } from '@/application/use-cases/ssh';
import { errorMessage, isDesktop, sshGateway } from '@/infrastructure/api/ssh-api';

export const statusLabels: Record<SshConnectionStatus, string> = {
  connecting: '连接中', verifyingHost: '等待指纹确认', authenticating: '认证中', connected: '已连接', disconnected: '已断开', failed: '连接失败'
};
export const activeSession = (session: SshSession) => !['disconnected', 'failed'].includes(session.status);
const useCases = createSshUseCases(sshGateway);
let subscriptions = 0;
interface SshState {
  sessions: Record<string, SshSession>;
  error: string | null;
  ready: boolean;
  accept: (session: SshSession) => void;
  initialize: () => Promise<() => void>;
  connect: (serverId: string) => Promise<void>;
  disconnect: (id: string) => Promise<void>;
  confirm: (id: string, accept: boolean) => Promise<void>;
}
export const useSshStore = create<SshState>((set, get) => ({
  sessions: {}, error: null, ready: false,
  accept: (session) => set((s) => {
    const current = s.sessions[session.sessionId];
    if (current && session.revision <= current.revision) return s;
    if (current && !activeSession(current) && activeSession(session)) return s;
    const sessions = { ...s.sessions, [session.sessionId]: session };
    const closed = Object.values(sessions).filter((item) => !activeSession(item)).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    for (const old of closed.slice(100)) delete sessions[old.sessionId];
    return { sessions };
  }),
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
    try { get().accept(await useCases.connect(serverId, sessionId)); }
    catch (e) { set({ error: errorMessage(e) }); }
  },
  disconnect: async (id) => {
    try { await useCases.disconnect(id); get().accept(await useCases.getStatus(id)); }
    catch (e) { set({ error: errorMessage(e) }); }
  },
  confirm: async (id, accept) => {
    try { get().accept(await useCases.confirmHost(id, accept)); }
    catch (e) { set({ error: errorMessage(e) }); }
  }
}));
