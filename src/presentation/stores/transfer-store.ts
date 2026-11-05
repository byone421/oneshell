import { create } from 'zustand';
import type { Transfer, TransferRequest } from '@/domain/entities/sftp';
import { mergeTransfer, createSftpUseCases } from '@/application/use-cases/sftp';
import { sftpGateway } from '@/infrastructure/api/sftp-api';
import { errorMessage } from '@/infrastructure/api/ssh-api';

export const sftp = createSftpUseCases(sftpGateway);
interface PendingDownload {
  id: string; request: TransferRequest; status: 'starting' | 'awaitingConfirmation' | 'failed'; error: string | null;
}
interface TransferState {
  transfers: Transfer[];
  downloads: PendingDownload[];
  download: (request: TransferRequest, id?: string) => Promise<void>;
  skipDownload: (id: string) => void;
  update: (transfer: Transfer) => void;
  initialize: () => Promise<() => void>;
}
export const useTransferStore = create<TransferState>((set, get) => ({
  transfers: [],
  downloads: [],
  skipDownload: (id) => set((s) => ({ downloads: s.downloads.filter((item) => item.id !== id) })),
  async download(request, id = crypto.randomUUID()) {
    if (get().downloads.some((item) => item.id === id && item.status === 'starting')) return;
    set((s) => ({ downloads: [...s.downloads.filter((item) => item.id !== id), { id, request, status: 'starting', error: null }] }));
    try {
      get().update(await sftp.start(request));
      get().skipDownload(id);
    } catch (error) {
      const conflict = typeof error === 'object' && error !== null && 'code' in error && error.code === 'fileExists';
      set((s) => ({ downloads: s.downloads.map((item) => item.id === id ? { ...item, status: conflict ? 'awaitingConfirmation' : 'failed', error: conflict ? null : errorMessage(error) } : item) }));
    }
  },
  update: (transfer) => set((s) => ({ transfers: mergeTransfer(s.transfers, transfer) })),
  async initialize() {
    const stop = await sftp.subscribe(get().update);
    try { for (const transfer of await sftp.transfers()) get().update(transfer); }
    catch (error) { stop(); throw error; }
    return stop;
  }
}));
