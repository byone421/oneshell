import { create } from 'zustand';
import type { ConflictResolution, Transfer, TransferInspection, TransferRequest } from '@/domain/entities/sftp';
import { mergeTransfer, createSftpUseCases } from '@/application/use-cases/sftp';
import { sftpGateway } from '@/infrastructure/api/sftp-api';
import { errorMessage } from '@/infrastructure/api/ssh-api';

export const sftp = createSftpUseCases(sftpGateway);
const downloadPolicies = new Map<string, ConflictResolution>();
const cancelledBatches = new Set<string>();
const activeDownloadBatches = new Map<string, string>();
const pendingTargets = new Map<string, string>();
const activeTargets = new Map<string, string>();
const closedSessions = new Set<string>();
interface PendingDownload {
  id: string; request: TransferRequest; status: 'starting' | 'awaitingConfirmation' | 'failed'; error: string | null;
  batchId?: string; inspection?: TransferInspection;
}
interface TransferState {
  transfers: Transfer[];
  downloads: PendingDownload[];
  download: (request: TransferRequest, id?: string, batchId?: string) => Promise<void>;
  resolveDownload: (id: string, resolution: ConflictResolution) => Promise<void>;
  cancelDownloads: (batchId: string) => Promise<void>;
  skipDownload: (id: string) => void;
  update: (transfer: Transfer) => void;
  initialize: () => Promise<() => void>;
  clearSession: (sessionId: string) => void;
}
export const useTransferStore = create<TransferState>((set, get) => ({
  transfers: [],
  downloads: [],
  clearSession(sessionId) {
    closedSessions.add(sessionId);
    for (const item of get().downloads.filter((item) => item.request.sessionId === sessionId)) {
      pendingTargets.delete(item.id);
      if (item.batchId) { downloadPolicies.delete(item.batchId); cancelledBatches.delete(item.batchId); }
    }
    for (const transfer of get().transfers.filter((item) => item.sessionId === sessionId)) {
      const batchId = activeDownloadBatches.get(transfer.transferId);
      if (batchId) { downloadPolicies.delete(batchId); cancelledBatches.delete(batchId); }
      activeDownloadBatches.delete(transfer.transferId); activeTargets.delete(transfer.transferId);
    }
    set((s) => ({ transfers: s.transfers.filter((item) => item.sessionId !== sessionId), downloads: s.downloads.filter((item) => item.request.sessionId !== sessionId) }));
  },
  skipDownload: (id) => { pendingTargets.delete(id); set((s) => ({ downloads: s.downloads.filter((item) => item.id !== id) })); },
  async cancelDownloads(batchId) {
    cancelledBatches.add(batchId); downloadPolicies.delete(batchId);
    for (const item of get().downloads) if (item.batchId === batchId) pendingTargets.delete(item.id);
    set((s) => ({ downloads: s.downloads.filter((item) => item.batchId !== batchId) }));
    await Promise.all([...activeDownloadBatches].filter(([, batch]) => batch === batchId).map(([id]) => sftp.cancel(id)));
  },
  async resolveDownload(id, resolution) {
    const current = get().downloads.find((item) => item.id === id);
    if (!current || current.status !== 'awaitingConfirmation') return;
    if (resolution.applyAll && current.batchId) downloadPolicies.set(current.batchId, resolution);
    const items = get().downloads.filter((item) => item.status === 'awaitingConfirmation' && (item.id === id || (resolution.applyAll && item.batchId && item.batchId === current.batchId)));
    for (const item of items) {
      if (resolution.action === 'skip') { get().skipDownload(item.id); continue; }
      const request = resolution.action === 'rename' ? await sftp.resolveTarget(item.request, resolution.applyAll ? undefined : resolution.newName, [...pendingTargets.values(), ...activeTargets.values()]) : { ...item.request, overwrite: resolution.action === 'overwrite', resume: resolution.action === 'resume' };
      await get().download(request, item.id, item.batchId);
    }
  },
  async download(request, id = crypto.randomUUID(), batchId) {
    if (closedSessions.has(request.sessionId)) return;
    if (batchId && cancelledBatches.has(batchId)) return;
    if (get().downloads.some((item) => item.id === id && item.status === 'starting')) return;
    pendingTargets.set(id, request.localPath);
    set((s) => ({ downloads: [...s.downloads.filter((item) => item.id !== id), { id, request, batchId, status: 'starting', error: null }] }));
    try {
      const transfer = await sftp.start(request);
      if (closedSessions.has(request.sessionId)) return;
      if (batchId && ['queued', 'running'].includes(transfer.status)) activeDownloadBatches.set(transfer.transferId, batchId);
      if (['queued', 'running'].includes(transfer.status)) activeTargets.set(transfer.transferId, request.localPath);
      get().update(transfer);
      if (batchId && cancelledBatches.has(batchId)) await sftp.cancel(transfer.transferId);
      get().skipDownload(id);
    } catch (error) {
      if (closedSessions.has(request.sessionId)) return;
      const conflict = typeof error === 'object' && error !== null && 'code' in error && error.code === 'fileExists';
      let inspection: TransferInspection | undefined;
      if (conflict) { try { inspection = await sftp.inspect(request); } catch { /* Missing metadata is shown explicitly; conflict decisions remain available. */ } }
      if (batchId && cancelledBatches.has(batchId)) { get().skipDownload(id); return; }
      set((s) => ({ downloads: s.downloads.map((item) => item.id === id ? { ...item, inspection, status: conflict ? 'awaitingConfirmation' : 'failed', error: conflict ? null : errorMessage(error) } : item) }));
      const policy = batchId ? downloadPolicies.get(batchId) : undefined;
      if (conflict && policy) await get().resolveDownload(id, policy);
    }
  },
  update: (transfer) => { if (closedSessions.has(transfer.sessionId)) return; if (!['queued', 'running'].includes(transfer.status)) { activeDownloadBatches.delete(transfer.transferId); activeTargets.delete(transfer.transferId); } set((s) => ({ transfers: mergeTransfer(s.transfers, transfer) })); },
  async initialize() {
    const stop = await sftp.subscribe(get().update);
    try { for (const transfer of await sftp.transfers()) get().update(transfer); }
    catch (error) { stop(); throw error; }
    return stop;
  }
}));
