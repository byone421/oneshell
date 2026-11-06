import { create } from 'zustand';
import type { ConnectionRecord } from '@/domain/entities/connection-history';
import { createConnectionHistoryUseCases } from '@/application/use-cases/connection-history';
import { connectionHistoryRepository } from '@/infrastructure/api/connection-history-api';
import { errorMessage } from '@/infrastructure/api/ssh-api';

const useCases = createConnectionHistoryUseCases(connectionHistoryRepository);
let revision = 0;
interface HistoryState {
  records: ConnectionRecord[];
  loading: boolean;
  clearing: boolean;
  error: string | null;
  load: () => Promise<void>;
  clear: () => Promise<void>;
}

export const useConnectionHistoryStore = create<HistoryState>((set, get) => ({
  records: [], loading: false, clearing: false, error: null,
  load: async () => {
    if (get().clearing) return;
    const request = ++revision;
    set({ loading: true, error: null });
    try {
      const records = await useCases.list();
      if (request === revision) set({ records, loading: false });
    } catch (error) { if (request === revision) set({ error: errorMessage(error), loading: false }); }
  },
  clear: async () => {
    if (get().clearing) return;
    ++revision;
    set({ clearing: true, loading: false, error: null });
    let cleared = false;
    try { await useCases.clear(); set({ records: [] }); cleared = true; }
    catch (error) { set({ error: errorMessage(error) }); }
    finally { set({ clearing: false }); }
    if (cleared) await get().load();
  }
}));
