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
  initialPath?: string;
  activeId: string;
  tabs: DirectoryTab<L>[];
}
export interface DirectoryState<L> extends DirectoryTab<L> {
  context: string | null;
  tabs: DirectoryTab<L>[];
  workspaces: Record<string, DirectoryWorkspace<L>>;
  patch: (patch: Partial<DirectoryTab<L>>) => void;
  openContext: (context: string, initialPath?: string) => boolean;
  addTab: (path?: string) => void;
  activateTab: (id: string) => void;
  closeTab: (id: string) => void;
  restore: (context: string, workspace: DirectoryWorkspace<L>) => void;
}
function emptyTab<L>(path = ''): DirectoryTab<L> {
  return { id: crypto.randomUUID(), path, pathInput: path, listing: null, selected: [], anchor: null,
    sort: null, scrollTop: 0, loading: false, error: null };
}
// Local and remote panes share tab bookkeeping; file operations stay with their existing services.
export function directoryState<L>(): StateCreator<DirectoryState<L>> {
  return (set, get) => {
    const commit = (tabs: DirectoryTab<L>[], activeId: string) => {
      const state = get();
      const active = tabs.find((tab) => tab.id === activeId);
      if (!active) return;
      const workspace = { initialPath: state.context ? state.workspaces[state.context]?.initialPath : undefined, activeId, tabs };
      set({ ...active, tabs, workspaces: state.context ? { ...state.workspaces, [state.context]: workspace } : state.workspaces });
    };
    const first = emptyTab<L>();
    return {
      ...first, context: null, tabs: [first], workspaces: {},
      patch: (patch) => {
        const state = get();
        commit(state.tabs.map((tab) => tab.id === state.id ? { ...tab, ...patch } : tab), state.id);
      },
      openContext: (context, initialPath) => {
        const state = get();
        if (state.context === context && state.workspaces[context]?.initialPath === initialPath) return false;
        const remembered = state.workspaces[context];
        const tab = emptyTab<L>(initialPath);
        const workspace = remembered && remembered.initialPath === initialPath ? remembered : { initialPath, activeId: tab.id, tabs: [tab] };
        const tabs = workspace.tabs.map((item) => ({ ...item, loading: false }));
        set({ context, ...tabs.find((item) => item.id === workspace.activeId)!, tabs,
          workspaces: { ...state.workspaces, [context]: { ...workspace, tabs } } });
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
      restore: (context, workspace) => {
        if (!workspace.tabs.length || !workspace.tabs.some((tab) => tab.id === workspace.activeId)) return;
        const tabs = workspace.tabs.map((tab) => ({ ...tab, loading: false }));
        const next = { ...workspace, tabs };
        const state = get();
        set({ workspaces: { ...state.workspaces, [context]: next },
          ...(state.context === context ? { ...tabs.find((tab) => tab.id === next.activeId)!, tabs } : {}) });
      }
    };
  };
}
