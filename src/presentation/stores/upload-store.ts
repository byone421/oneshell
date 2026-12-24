import { create } from 'zustand';
import type { LocalListing, UploadBatch } from '@/domain/entities/upload';
import { createUploadUseCases, mergeBatch } from '@/application/use-cases/upload';
import { uploadGateway } from '@/infrastructure/api/upload-api';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { directoryState, normalizeDirectoryPaths, type DirectoryInitialPaths, type DirectoryState } from './directory-store';
export const uploads = createUploadUseCases(uploadGateway);
const closedSessions = new Set<string>();
interface UploadState {
  batches: UploadBatch[];
  update: (batch: UploadBatch) => void;
  initialize: () => Promise<() => void>;
  clearSession: (sessionId: string) => void;
}
export const useUploadStore = create<UploadState>((set, get) => ({
  batches: [], update: (batch) => { if (!closedSessions.has(batch.sessionId)) set((s) => ({ batches: mergeBatch(s.batches, batch) })); },
  clearSession: (sessionId) => { closedSessions.add(sessionId); set((s) => ({ batches: s.batches.filter((batch) => batch.sessionId !== sessionId) })); },
  async initialize() {
    const stop = await uploads.subscribe(get().update);
    try { for (const batch of await uploads.list()) get().update(batch); }
    catch (error) { stop(); throw error; }
    return stop;
  }
}));
let listingVersion = 0;
interface LocalState extends DirectoryState<LocalListing> {
  open: (sessionId: string | null, initialPaths?: DirectoryInitialPaths) => Promise<void>;
  select: (selected: string[], anchor: string | null) => void;
  load: (path: string | null, preserve?: boolean) => Promise<void>;
  refresh: () => Promise<void>;
}
export const useLocalStore = create<LocalState>((set, get, api) => {
  const base = directoryState<LocalListing>()(set, get, api);
  const current = (version: number, context: string | null, id: string) =>
    version === listingVersion && get().context === context && get().id === id;
  const activate = (change: () => void) => {
    ++listingVersion;
    change();
    const state = get();
    state.patch({ loading: false });
    if (!state.listing && state.path) void openDirectory(state.path, true);
    else void state.load(state.path || null, true);
  };
  const openDirectory = async (path?: string, preserve = false) => {
    const version = ++listingVersion;
    const { context, id } = get();
    get().patch({ loading: true, error: null });
    try {
      const listing = await uploads.openLocalDirectory(path);
      if (current(version, context, id)) {
        const state = get();
        state.patch({ listing, path: listing.path, pathInput: listing.path, ...(preserve ? { selected: state.selected.filter((item) => listing.files.some((file) => file.path === item)) } : { selected: [], anchor: null, scrollTop: 0 }) });
      }
    } catch (error) { if (current(version, context, id)) get().patch({ error: errorMessage(error) }); }
    finally { if (current(version, context, id)) get().patch({ loading: false }); }
  };
  return {
    ...base,
    async open(sessionId, initialPaths) {
      const key = sessionId ?? 'no-terminal';
      const remembered = get().workspaces[key];
      if (!get().openContext(key, initialPaths)) return;
      const state = get();
      if (state.listing || (remembered && state.path)) { await state.load(state.path, true); return; }
      await openDirectory(normalizeDirectoryPaths(initialPaths)[0]);
    },
    select: (selected, anchor) => get().patch({ selected, anchor }),
    restore: (context, workspace) => { ++listingVersion; base.restore(context, workspace); },
    addTab: (path) => activate(() => base.addTab(path)),
    activateTab: (id) => { if (id !== get().id && get().tabs.some((tab) => tab.id === id)) activate(() => base.activateTab(id)); },
    closeTab: (id) => {
      const state = get();
      if (state.tabs.length < 2) return;
      if (id === state.id) activate(() => base.closeTab(id));
      else base.closeTab(id);
    },
    async load(path, preserve = false) {
      const version = ++listingVersion;
      const { context, id } = get();
      get().patch({ loading: true, error: null });
      try {
        const listing = await uploads.localList(path);
        if (current(version, context, id)) {
          const state = get();
          state.patch({ listing, path: listing.path, ...(preserve ? { selected: state.selected.filter((path) => listing.files.some((file) => file.path === path)) } :
            { pathInput: listing.path, selected: [], anchor: null, scrollTop: 0 }) });
        }
      } catch (error) { if (current(version, context, id)) get().patch({ error: errorMessage(error) }); }
      finally { if (current(version, context, id)) get().patch({ loading: false }); }
    },
    async refresh() {
      const { listing, loading, context, id } = get();
      if (!listing || loading) return;
      const version = listingVersion;
      try {
        const next = await uploads.localList(listing.path);
        if (current(version, context, id)) get().patch({ listing: next, selected: get().selected.filter((path) => next.files.some((file) => file.path === path)) });
      } catch (error) { if (current(version, context, id)) get().patch({ error: errorMessage(error) }); }
    }
  };
});
