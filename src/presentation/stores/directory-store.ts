import type { StateCreator } from 'zustand';
import type { FileSort } from '@/presentation/components/file-sort';

export interface DirectoryTab<L> {
  id: string;
  path: string;
  pathInput: string;
  listing: L | null;
  selected: string[];
  anchor: string | null;
  sort: FileSort | null;
  scrollTop: number;
  loading: boolean;
  error: string | null;
}
export interface DirectoryWorkspace<L> {
  initialPaths?: string[];
  /** Legacy snapshot field kept for workspace handoff compatibility. */
  initialPath?: string;
  activeId: string;
  tabs: DirectoryTab<L>[];
}
export type DirectoryInitialPaths = string | string[] | null | undefined;
export interface DirectoryState<L> extends DirectoryTab<L> {
  context: string | null;
  tabs: DirectoryTab<L>[];
  workspaces: Record<string, DirectoryWorkspace<L>>;
  patch: (patch: Partial<DirectoryTab<L>>) => void;
  openContext: (context: string, initialPaths?: DirectoryInitialPaths) => boolean;
  addTab: (path?: string) => void;
  activateTab: (id: string) => void;
  closeTab: (id: string) => void;
  resetContext: (context: string) => void;
  restore: (context: string, workspace: DirectoryWorkspace<L>) => void;
}
function emptyTab<L>(path = ''): DirectoryTab<L> {
  return { id: crypto.randomUUID(), path, pathInput: path, listing: null, selected: [], anchor: null,
    sort: null, scrollTop: 0, loading: false, error: null };
}
export function normalizeDirectoryPaths(initialPaths: DirectoryInitialPaths): string[] {
  const paths = Array.isArray(initialPaths) ? initialPaths : initialPaths ? [initialPaths] : [];
  return [...new Set(paths.map((path) => path.trim()).filter(Boolean))];
}
function initialTabs<L>(initialPaths: string[]): DirectoryTab<L>[] {
  return initialPaths.length ? initialPaths.map((path) => emptyTab<L>(path)) : [emptyTab<L>()];
}
function samePaths(left: string[] | undefined, right: string[]): boolean {
  const previous = left ?? [];
  return previous.length === right.length && previous.every((path, index) => path === right[index]);
}
// Local and remote panes share tab bookkeeping; file operations stay with their existing services.
export function directoryState<L>(): StateCreator<DirectoryState<L>> {
  return (set, get) => {
    const restoredContexts = new Set<string>();
    const commit = (tabs: DirectoryTab<L>[], activeId: string) => {
      const state = get();
      const active = tabs.find((tab) => tab.id === activeId);
      if (!active) return;
      const remembered = state.context ? state.workspaces[state.context] : undefined;
      const workspace = { initialPaths: remembered?.initialPaths, initialPath: remembered?.initialPath, activeId, tabs };
      set({ ...active, tabs, workspaces: state.context ? { ...state.workspaces, [state.context]: workspace } : state.workspaces });
    };
    const first = emptyTab<L>();
    return {
      ...first, context: null, tabs: [first], workspaces: {},
      patch: (patch) => {
        const state = get();
        commit(state.tabs.map((tab) => tab.id === state.id ? { ...tab, ...patch } : tab), state.id);
      },
      openContext: (context, initialPaths) => {
        const state = get();
        const remembered = state.workspaces[context];
        const normalizedPaths = normalizeDirectoryPaths(initialPaths);
        const reuseRestored = restoredContexts.delete(context);
        if (state.context === context && !reuseRestored && (!remembered || samePaths(remembered.initialPaths, normalizedPaths))) return false;
        const reuseTabs = reuseRestored && remembered && samePaths(remembered.initialPaths, normalizedPaths);
        const tabs = reuseTabs ? remembered.tabs : initialTabs<L>(normalizedPaths);
        const workspace = reuseTabs ? remembered : { initialPaths: normalizedPaths, activeId: tabs[0].id, tabs };
        const restoredTabs = tabs.map((item) => ({ ...item, loading: false }));
        const activeId = restoredTabs.some((item) => item.id === workspace.activeId) ? workspace.activeId : restoredTabs[0].id;
        set({ context, ...restoredTabs.find((item) => item.id === activeId)!, tabs: restoredTabs,
          workspaces: { ...state.workspaces, [context]: { ...workspace, activeId, tabs: restoredTabs } } });
        return true;
      },
      addTab: (path) => {
        const state = get();
        const tab = emptyTab<L>(path ?? state.path);
        commit([...state.tabs, tab], tab.id);
      },
      activateTab: (id) => {
        const state = get();
        if (state.id !== id) commit(state.tabs.map((tab) => ({ ...tab, loading: false })), id);
      },
      closeTab: (id) => {
        const state = get();
        if (state.tabs.length < 2) return;
        const index = state.tabs.findIndex((tab) => tab.id === id);
        if (index < 0) return;
        const tabs = state.tabs.filter((tab) => tab.id !== id);
        commit(tabs, state.id === id ? tabs[Math.min(index, tabs.length - 1)].id : state.id);
      },
      resetContext: (context) => {
        const state = get();
        const workspaces = { ...state.workspaces };
        delete workspaces[context];
        restoredContexts.delete(context);
        if (state.context !== context) { set({ workspaces }); return; }
        const first = emptyTab<L>();
        set({ ...first, context: null, tabs: [first], workspaces });
      },
      restore: (context, workspace) => {
        if (!workspace.tabs.length || !workspace.tabs.some((tab) => tab.id === workspace.activeId)) return;
        const tabs = workspace.tabs.map((tab) => ({ ...tab, loading: false }));
        const next = { ...workspace, tabs };
        restoredContexts.add(context);
        const state = get();
        set({ workspaces: { ...state.workspaces, [context]: next },
          ...(state.context === context ? { ...tabs.find((tab) => tab.id === next.activeId)!, tabs } : {}) });
      }
    };
  };
}
