import { create } from 'zustand';
import type { LocalListing, UploadBatch } from '@/domain/entities/upload';
import { createUploadUseCases, mergeBatch } from '@/application/use-cases/upload';
import { uploadGateway } from '@/infrastructure/api/upload-api';
import { errorMessage } from '@/infrastructure/api/ssh-api';
export const uploads = createUploadUseCases(uploadGateway);
interface UploadState {
  batches: UploadBatch[];
  update: (batch: UploadBatch) => void;
  initialize: () => Promise<() => void>;
}
export const useUploadStore = create<UploadState>((set, get) => ({
  batches: [], update: (batch) => set((s) => ({ batches: mergeBatch(s.batches, batch) })),
  async initialize() {
    const stop = await uploads.subscribe(get().update);
    try { for (const batch of await uploads.list()) get().update(batch); }
    catch (error) { stop(); throw error; }
    return stop;
  }
}));
let listingVersion = 0;
interface LocalState {
  listing: LocalListing | null; selected: string[]; anchor: string | null; loading: boolean; error: string | null;
  select: (selected: string[], anchor: string | null) => void;
  load: (path: string | null) => Promise<void>;
  refresh: () => Promise<void>;
}
export const useLocalStore = create<LocalState>((set, get) => ({
  listing: null, selected: [], anchor: null, loading: false, error: null,
  select: (selected, anchor) => set({ selected, anchor }),
  async load(path) {
    const version = ++listingVersion; set({ loading: true, error: null });
    try { const listing = await uploads.localList(path); if (version === listingVersion) set({ listing, selected: [], anchor: null }); }
    catch (error) { if (version === listingVersion) set({ error: errorMessage(error) }); }
    finally { if (version === listingVersion) set({ loading: false }); }
  },
  async refresh() {
    const { listing, loading } = get();
    if (!listing || loading) return;
    const version = listingVersion;
    try {
      const next = await uploads.localList(listing.path);
      if (version === listingVersion) set((s) => ({ listing: next, selected: s.selected.filter((path) => next.files.some((file) => file.path === path)) }));
    } catch (error) { if (version === listingVersion) set({ error: errorMessage(error) }); }
  }
}));
