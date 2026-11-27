import type { LocalEntry, UploadBatch, UploadGateway } from '@/domain/entities/upload';
export const uploadActive = (status: string) => !['completed', 'failed', 'cancelled', 'skipped'].includes(status);
export function mergeBatch(current: UploadBatch[], next: UploadBatch) {
  const old = current.find((b) => b.id === next.id);
  if (old) return old.revision >= next.revision ? current : current.map((batch) => batch.id === next.id ? next : batch);
  return [next, ...current];
}
export function localSelection(files: LocalEntry[], selected: string[], anchor: string | null, path: string, ctrl: boolean, shift: boolean) {
  const end = files.findIndex((f) => f.path === path); const start = files.findIndex((f) => f.path === anchor);
  if (shift && start >= 0 && end >= 0) {
    const range = files.slice(Math.min(start, end), Math.max(start, end) + 1).map((f) => f.path);
    return [...new Set(ctrl ? [...selected, ...range] : range)];
  }
  return selected.includes(path) ? selected.filter((p) => p !== path) : [...selected, path];
}
export const createUploadUseCases = (gateway: UploadGateway) => ({
  resolve: (...args: Parameters<UploadGateway['resolve']>) => gateway.resolve(...args),
  localList: (...args: Parameters<UploadGateway['localList']>) => gateway.localList(...args),
  localCreate: (...args: Parameters<UploadGateway['localCreate']>) => gateway.localCreate(...args),
  localReadText: (...args: Parameters<UploadGateway['localReadText']>) => gateway.localReadText(...args),
  localWriteText: (...args: Parameters<UploadGateway['localWriteText']>) => gateway.localWriteText(...args),
  localRename: (...args: Parameters<UploadGateway['localRename']>) => gateway.localRename(...args),
  async localRemove(paths: string[]) {
    let removedCount = 0;
    for (const path of paths) {
      try {
        await gateway.localRemove(path);
        removedCount++;
      } catch (error) {
        return { removedCount, failure: { error } };
      }
    }
    return { removedCount, failure: null };
  },
  localOpen: (...args: Parameters<UploadGateway['localOpen']>) => gateway.localOpen(...args),
  async openLocalDirectory(path?: string) {
    if (path) {
      try { return await gateway.localList(path); }
      catch { /* Invalid or inaccessible initial directories use the default. */ }
    }
    return gateway.localList(null);
  },
  create: (...args: Parameters<UploadGateway['create']>) => gateway.create(...args),
  list: () => gateway.list(),
  items: (...args: Parameters<UploadGateway['items']>) => gateway.items(...args),
  decide: (...args: Parameters<UploadGateway['decide']>) => gateway.decide(...args),
  cancel: (...args: Parameters<UploadGateway['cancel']>) => gateway.cancel(...args),
  subscribe: (...args: Parameters<UploadGateway['subscribe']>) => gateway.subscribe(...args)
});
