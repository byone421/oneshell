import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, FolderTree, GripVertical, History, House, Moon, Plus, Search, Settings, Star, Sun, X } from 'lucide-react';
import type { Server } from '@/domain/entities/server';
import type { TerminalTab } from '@/domain/entities/terminal';
import { isDarkTheme, themes, terminalThemeOptions, type Theme, type TerminalThemeId } from '@/presentation/themes';
import { useTheme } from '@/presentation/use-theme';
import { useTerminalTheme } from '@/presentation/use-terminal-theme';
import type { ServerFormValues } from '@/application/dto/server-form';
import { useServerStore } from '@/presentation/stores/server-store';
import { ConnectionHistoryView } from '@/presentation/components/ConnectionHistoryView';
import { HomeView } from '@/presentation/components/HomeView';
import { HostKeyDialog } from '@/presentation/components/ConnectionPanel';
import { TerminalWorkspace, type TerminalArrangement } from '@/presentation/components/TerminalWorkspace';
import { WindowControls } from '@/presentation/components/WindowControls';
import { ExitConfirmation } from '@/presentation/components/ExitConfirmation';
import { SftpWorkspace } from '@/presentation/components/SftpWorkspace';
import { MonitorPanel } from '@/presentation/components/MonitorPanel';
import { ServicePanel } from '@/presentation/components/ServicePanel';
import { useTransferStore } from '@/presentation/stores/transfer-store';
import { useUploadStore } from '@/presentation/stores/upload-store';
import { useTerminalStore } from '@/presentation/stores/terminal-store';
import { terminalShortcut } from '@/presentation/terminal-shortcuts';
import { toggleFullscreen } from '@/infrastructure/api/terminal-api';
import { ServerDialog } from '@/presentation/components/ServerDialog';
import { ServerDeleteDialog } from '@/presentation/components/ServerDeleteDialog';
import { GroupSettings } from '@/presentation/components/GroupSettings';
import { useI18n } from '@/presentation/i18n';
import { clipboard } from '@/presentation/clipboard';
import { activeSession, useSshStore } from '@/presentation/stores/ssh-store';
import { isDesktop, errorMessage } from '@/infrastructure/api/ssh-api';
import { hostSftpWorkspaces, openSftpWindow, openServicesWindow, openMonitorWindow, windowApi } from '@/infrastructure/api/window-api';
import { useSftpSettings, type SftpPosition } from '@/presentation/stores/sftp-settings-store';
import { QuickCommandSettings } from '@/presentation/components/QuickCommandSettings';
import { QuickCommandEditorWindow } from '@/presentation/components/QuickCommandEditorWindow';
import { ForwardingPanel } from '@/presentation/components/ForwardingPanel';
import { listen } from '@tauri-apps/api/event';
import { snapshotSftpWorkspace, restoreSftpWorkspace } from '@/presentation/stores/sftp-directory-workspace';
import appIcon from '@/assets/app-icon.png';
import { version } from '../../package.json';

type ActiveView = 'home' | 'servers' | 'history' | 'settings';
const maxArrangedTerminals = 8;
const terminalArrangements = [
  ['vertical', '垂直排列'], ['horizontal', '水平排列'], ['grid', '网格排列'], ['single', '恢复单窗口']
] as const satisfies ReadonlyArray<readonly [TerminalArrangement, string]>;

const emptyForm: ServerFormValues = { name: '', host: '', port: 22, username: 'root', authType: 'password', groupId: null, remark: '', sftpLocalPaths: '', sftpRemotePaths: '', sshOptions: { proxyMode: 'direct', proxyJumpServerIds: [], forwardAgent: false, forwardingProfiles: [] } };
const themeLabels: Record<Theme, string> = {
  light: '浅色', dark: '暗色', midnight: '午夜', forest: '森林',
  violet: '紫雾', amber: '暖金', sage: '护眼绿', rose: '柔粉', clay: '暖褐'
};

function serverFormValues(server: Server): ServerFormValues {
  return {
    name: server.name, host: server.host, port: server.port, username: server.username,
    authType: server.authType, groupId: server.groupId, remark: server.remark ?? '',
    privateKeyPath: server.privateKeyPath,
    sftpLocalPaths: server.sftpLocalPaths?.join('\n') ?? '', sftpRemotePaths: server.sftpRemotePaths?.join('\n') ?? '',
    sshOptions: server.sshOptions ?? { proxyMode: 'direct', proxyJumpServerIds: [], forwardAgent: false, forwardingProfiles: [] }
  };
}

function serverAddress(server: Server): string {
  const host = server.host.includes(':') && !server.host.startsWith('[') ? `[${server.host}]` : server.host;
  return `${host}:${server.port}`;
}

function MainApp() {
  const { t, language, setLanguage } = useI18n();
  const [activeView, setActiveView] = useState<ActiveView>('home');
  const [search, setSearch] = useState('');
  const [serverForm, setServerForm] = useState<{ initial: ServerFormValues; editingId?: string } | null>(null);
  const [serverMenu, setServerMenu] = useState<{ server: Server; trigger: HTMLElement; left: number; top: number } | null>(null);
  const [deletingServer, setDeletingServer] = useState<Server | null>(null);
  const editingId = serverForm?.editingId;
  const [rightPanel, setRightPanel] = useState<'sftp' | 'monitor' | 'services' | 'forwarding' | null>(null);
  const [collapsed, setCollapsed] = useState(() => window.matchMedia('(max-width: 640px)').matches);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const [draggedGroup, setDraggedGroup] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null);
  const [draggedServer, setDraggedServer] = useState<{ id: string; groupId: string | null } | null>(null);
  const [serverDropTarget, setServerDropTarget] = useState<{ id: string; after: boolean } | null>(null);
  const [reordering, setReordering] = useState(false);
  const [theme, setTheme] = useTheme();
  const [terminalTheme, setTerminalTheme] = useTerminalTheme();
  const [showTabNumbers, setShowTabNumbers] = useState(() => localStorage.getItem('oneshell-show-tab-numbers') === 'true');
  const [tabMenu, setTabMenu] = useState<{ tabId: string; x: number; y: number; trigger: HTMLButtonElement | null; openLeft: boolean } | null>(null);
  const [localTerminalMenu, setLocalTerminalMenu] = useState<{ left: number; top: number; trigger: HTMLButtonElement } | null>(null);
  const [arrangementMenuOpen, setArrangementMenuOpen] = useState(false);
  const [terminalArrangement, setTerminalArrangement] = useState<TerminalArrangement>('single');
  const [arrangementLimit, setArrangementLimit] = useState<number | null>(null);
  const arrangementDialog = useRef<HTMLDialogElement>(null);
  const [renamingTab, setRenamingTab] = useState<{ tabId: string; title: string } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { servers, groups, selectedId, select, add, update, remove, load, error, reorderGroups, reorder: reorderServersInStore } = useServerStore();
  const [sshError, setSshError] = useState<string | null>(null);
  const [closeBlocked, setCloseBlocked] = useState(false);
  const reportWindowError = useCallback((error: unknown) => setSshError(errorMessage(error)), []);
  useEffect(() => {
    try {
      localStorage.removeItem('oneshell-workspace-v1');
      for (let index = localStorage.length - 1; index >= 0; index -= 1) {
        const key = localStorage.key(index);
        if (key?.startsWith('oneshell-sftp-workspace-')) localStorage.removeItem(key);
      }
    } catch { /* Ignore unavailable browser storage. */ }
  }, []);
  useEffect(() => {
    void windowApi.recoverQuickCommandsModal().catch(reportWindowError);
  }, [reportWindowError]);
  useEffect(() => {
    if (isDesktop()) void windowApi.recoverQuickCommandsModal().catch(reportWindowError);
  }, [reportWindowError]);
  useEffect(() => {
    if (!isDesktop()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void windowApi.onCloseBlocked(() => setCloseBlocked(true)).then((unlisten) => {
      if (disposed) unlisten(); else stop = unlisten;
    }).catch(reportWindowError);
    return () => { disposed = true; stop?.(); };
  }, [reportWindowError]);
  useEffect(() => {
    if (!isDesktop()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void useTransferStore.getState().initialize().then((cleanup) => { if (disposed) cleanup(); else stop = cleanup; }).catch(reportWindowError);
    return () => { disposed = true; stop?.(); };
  }, [reportWindowError]);
  useEffect(() => {
    if (!isDesktop()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void useUploadStore.getState().initialize().then((cleanup) => { if (disposed) cleanup(); else stop = cleanup; }).catch(reportWindowError);
    return () => { disposed = true; stop?.(); };
  }, [reportWindowError]);
  useEffect(() => {
    void load();
    let disposed = false;
    let stop: (() => void) | undefined;
    void useSshStore.getState().initialize().then((cleanup) => { if (disposed) cleanup(); else stop = cleanup; }).catch((e: unknown) => setSshError(errorMessage(e)));
    return () => { disposed = true; stop?.(); };
  }, [load]);
  useEffect(() => {
    if (!isDesktop()) return;
    let stop: (() => void) | undefined;
    void listen<{ sessionId: string; position: 'right' | 'bottom' }>('sftp://dock', ({ payload }) => {
      useSftpSettings.getState().setPosition(payload.position);
      const tab = useTerminalStore.getState().tabs.find((item) => item.sessionId === payload.sessionId);
      if (tab) useTerminalStore.getState().select(tab.id);
      setActiveView('servers'); setRightPanel('sftp');
    }).then((unlisten) => { stop = unlisten; }).catch(reportWindowError);
    return () => stop?.();
  }, [reportWindowError]);
  useEffect(() => {
    if (!isDesktop()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void hostSftpWorkspaces(snapshotSftpWorkspace, restoreSftpWorkspace).then((cleanup) => {
      if (disposed) cleanup(); else stop = cleanup;
    }).catch(reportWindowError);
    return () => { disposed = true; stop?.(); };
  }, [reportWindowError]);
  const filtered = useMemo(() => servers.filter((server) => `${server.name} ${server.host} ${server.username}`.toLowerCase().includes(search.toLowerCase())), [servers, search]);
  const selected = servers.find((server) => server.id === selectedId) ?? null;
  const { tabs, activeId, select: selectTab, rename: renameTab, remove: closeTab, next: nextTab, open: openTerminal } = useTerminalStore();
  const activeTab = tabs.find((tab) => tab.id === activeId);
  const activeSessionId = activeTab?.sessionId ?? null;
  const activeServerName = servers.find((server) => server.id === activeTab?.serverId)?.name ?? activeTab?.title;
  const togglePanel = (panel: 'sftp' | 'monitor' | 'services' | 'forwarding', tab: TerminalTab) => {
    if (useSshStore.getState().sessions[tab.sessionId]?.status !== 'connected') return;
    const sameVisibleSession = activeView === 'servers' && activeSessionId === tab.sessionId;
    selectTab(tab.id);
    setActiveView('servers');
    if (panel === 'sftp' && useSftpSettings.getState().position === 'window') {
      if (!useTransferStore.getState().downloads.length) {
        const serverName = servers.find((server) => server.id === tab.serverId)?.name ?? tab.title;
        void openSftpWindow(tab.sessionId, serverName).then(() => {
          if (useTerminalStore.getState().activeId === tab.id) {
            setRightPanel((current) => current === rightPanel ? null : current);
          }
        }).catch(reportWindowError);
        return;
      }
    }
    setRightPanel((current) => sameVisibleSession && current === panel ? null : panel);
  };
  const newTerminal = () => {
    const active = tabs.find((tab) => tab.id === activeId);
    const server = servers.find((s) => s.id === (active?.kind === 'local' ? selectedId : active?.serverId ?? selectedId));
    if (!server) { selectTab(null); setActiveView('servers'); return; }
    const connected = Object.values(useSshStore.getState().sessions).find((s) => s.serverId === server.id && s.status === 'connected');
    if (connected) openTerminal(connected.sessionId, server.id, server.name);
    else void useSshStore.getState().connect(server.id);
    setActiveView('servers');
  };
  const openLocalTerminal = (shell: 'cmd' | 'powerShell' | 'default', title: string) => {
    openTerminal(crypto.randomUUID(), 'local', title, 'local', shell);
    setRightPanel(null);
    setActiveView('servers');
    setLocalTerminalMenu(null);
  };
  const localShells = navigator.userAgent.includes('Windows')
    ? [['cmd', 'CMD'], ['powerShell', 'PowerShell']] as const
    : [['default', navigator.userAgent.includes('Macintosh') ? 'zsh' : 'Bash']] as const;
  const createTerminal = () => {
    setLocalTerminalMenu(null);
    if (isDesktop() && (activeTab?.kind === 'local' || (!activeTab && !selectedId))) {
      const [shell, title] = localShells.find(([shell]) => shell === activeTab?.localShell) ?? localShells[0];
      openLocalTerminal(shell, title);
      return;
    }
    newTerminal();
  };
  const dismissLocalTerminalMenu = () => {
    localTerminalMenu?.trigger.focus();
    setLocalTerminalMenu(null);
  };
  const chooseServer = (id: string) => { select(id); selectTab(null); setActiveView('servers'); };
  const quickConnect = (server: Server) => {
    select(server.id); setActiveView('servers');
    void useSshStore.getState().quickConnect(server.id, server.name);
  };

  useEffect(() => { localStorage.setItem('oneshell-theme', theme); }, [theme]);
  useEffect(() => {
    localStorage.setItem('oneshell-show-tab-numbers', String(showTabNumbers));
  }, [showTabNumbers]);
  const arrangementOverLimit = tabs.length > maxArrangedTerminals;
  useEffect(() => {
    if (terminalArrangement === 'single' || !arrangementOverLimit) return;
    setTerminalArrangement('single');
    setArrangementLimit(tabs.length);
  }, [arrangementOverLimit, tabs.length, terminalArrangement]);
  useEffect(() => {
    const dialog = arrangementDialog.current;
    if (arrangementLimit !== null && dialog && !dialog.open) dialog.showModal();
  }, [arrangementLimit]);

  const openTabMenu = (event: MouseEvent, tabId: string) => {
    event.preventDefault();
    selectTab(tabId);
    setActiveView('servers');
    let x = Math.max(8, Math.min(event.clientX, window.innerWidth - 208));
    const openLeft = x + 408 > window.innerWidth;
    if (window.innerWidth > 430 && openLeft) x = Math.max(208, x);
    const menuHeight = window.innerWidth <= 430 ? 400 : 270;
    const y = Math.max(8, Math.min(event.clientY, window.innerHeight - menuHeight));
    setArrangementMenuOpen(false);
    setTabMenu({ tabId, x, y, trigger: event.currentTarget.querySelector('button[role="tab"]'), openLeft });
  };
  const dismissTabMenu = () => {
    tabMenu?.trigger?.focus();
    setTabMenu(null);
  };
  const arrangeTerminals = (arrangement: TerminalArrangement) => {
    dismissTabMenu();
    if (arrangement !== 'single' && arrangementOverLimit) {
      setArrangementLimit(tabs.length);
      return;
    }
    setTerminalArrangement(arrangement);
  };
  const renameContextTab = () => {
    const tab = tabs.find((item) => item.id === tabMenu?.tabId);
    if (!tab) return;
    setRenamingTab({ tabId: tab.id, title: tab.title });
    setTabMenu(null);
  };
  const closeContextTabs = (keep: (index: number) => boolean) => {
    tabs.forEach((tab, index) => { if (!keep(index)) closeTab(tab.id); });
    setTabMenu(null);
  };

  const openCreate = (groupId: string | null = null) => setServerForm({ initial: { ...emptyForm, groupId } });
  const openEdit = (server: Server) => setServerForm({ initial: serverFormValues(server), editingId: server.id });
  const openCopy = (server: Server) => setServerForm({
    initial: { ...serverFormValues(server), name: t('{name} 的副本', { name: server.name }) }
  });
  const openServerMenu = (server: Server, trigger: HTMLElement, position?: { left: number; top: number }) => {
    const { top, bottom, right } = trigger.getBoundingClientRect();
    setServerMenu({
      server, trigger,
      left: Math.max(8, Math.min(position?.left ?? right - 156, window.innerWidth - 164)),
      top: Math.max(8, Math.min(position?.top ?? (bottom + 220 <= window.innerHeight ? bottom + 4 : top - 212), window.innerHeight - 220))
    });
  };
  const closeServerMenu = () => {
    serverMenu?.trigger.focus();
    setServerMenu(null);
  };
  const copyServerText = async (text: string) => {
    closeServerMenu();
    setSshError(null);
    try { await clipboard.writeText(text); }
    catch { setSshError(t('复制失败，请检查剪贴板权限后重试。')); }
  };
  const closeServerForm = () => setServerForm(null);
  const focusServerSearch = () => { setActiveView('servers'); setCollapsed(false); requestAnimationFrame(() => searchRef.current?.focus()); };
  const save = async (values: ServerFormValues) => {
    await (editingId ? update(editingId, values) : add(values));
    closeServerForm();
  };
  const toggleFavorite = (id: string) => setFavorites((current) => current.includes(id) ? current.filter((favorite) => favorite !== id) : [...current, id]);
  const toggleGroup = (id: string) => setCollapsedGroups((current) => current.includes(id) ? current.filter((group) => group !== id) : [...current, id]);
  const moveGroup = async (id: string, targetId: string, after: boolean) => {
    if (reordering || id === targetId) return;
    const ids = groups.map((group) => group.id).filter((groupId) => groupId !== id);
    const target = ids.indexOf(targetId);
    if (target < 0) return;
    ids.splice(target + Number(after), 0, id);
    if (ids.every((groupId, index) => groupId === groups[index].id)) return;
    setReordering(true); setSshError(null);
    try { await reorderGroups(ids); }
    catch (e) { setSshError(errorMessage(e)); }
    finally { setReordering(false); }
  };
  const moveServer = async (id: string, targetId: string, after: boolean, groupId: string | null) => {
    if (reordering || id === targetId) return;
    const ordered = servers.filter((server) => server.groupId === groupId).sort((a, b) => a.sortOrder - b.sortOrder);
    const ids = ordered.map((server) => server.id).filter((serverId) => serverId !== id);
    const target = ids.indexOf(targetId);
    if (target < 0) return;
    ids.splice(target + Number(after), 0, id);
    if (ids.every((serverId, index) => serverId === ordered[index]?.id)) return;
    setReordering(true); setSshError(null);
    try { await reorderServersInStore(ids); }
    catch (e) { setSshError(errorMessage(e)); }
    finally { setReordering(false); }
  };

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (serverForm || deletingServer || target?.closest('[role="dialog"], [role="alertdialog"]')) return;
      const editingField = Boolean(target?.closest('input, textarea, select, [contenteditable="true"]')) && !target?.closest('.xterm');
      const action = terminalShortcut(event, editingField);
      if (!action) return;
      event.preventDefault(); event.stopPropagation();
      if (action === 'new') createTerminal();
      if (action === 'close' && activeId) closeTab(activeId);
      if (action === 'next') { nextTab(); setActiveView('servers'); }
      if (activeTab && (action === 'files' || action === 'monitor')) togglePanel(action === 'files' ? 'sftp' : 'monitor', activeTab);
      if (action === 'fullscreen') void toggleFullscreen().catch(reportWindowError);
    };
    window.addEventListener('keydown', handleShortcut, true);
    return () => window.removeEventListener('keydown', handleShortcut, true);
  }, [activeId, activeTab, closeTab, createTerminal, deletingServer, nextTab, reportWindowError, serverForm, togglePanel]);

  return <div className="app-shell" data-theme={theme} onContextMenuCapture={(event) => {
    const target = event.target;
    if (!(target instanceof Element) || !target.closest('input, textarea, select, [contenteditable="true"]')) event.preventDefault();
  }}>
    <header className="topbar" data-tauri-drag-region>
      <div className="brand"><img className="brand-mark" src={appIcon} alt="" width={21} height={21} /><span>OneShell</span></div>
      <div className="topbar-spacer" />
      <button className="icon-button theme-toggle" title={isDarkTheme(theme) ? t('切换为浅色主题') : t('切换为暗色主题')} aria-label={isDarkTheme(theme) ? t('切换为浅色主题') : t('切换为暗色主题')} onClick={() => setTheme(isDarkTheme(theme) ? 'light' : 'dark')}>{isDarkTheme(theme) ? <Sun size={16} /> : <Moon size={16} />}</button>
      <button className="icon-button top-settings" title={t('设置')} aria-label={t('设置')} onClick={() => setActiveView('settings')}><Settings size={16} /></button>
      <WindowControls onError={reportWindowError} />
    </header>

    {closeBlocked && <div className="modal-backdrop"><section className="dialog sftp-dialog" role="alertdialog" aria-modal="true" aria-labelledby="close-blocked-title" aria-describedby="close-blocked-description" onKeyDown={(event) => { if (event.key === 'Escape') setCloseBlocked(false); }}>
      <h2 id="close-blocked-title">{t('请先关闭 SFTP 窗口')}</h2>
      <p id="close-blocked-description">{t('仍有独立 SFTP 窗口打开。请先关闭这些窗口，或将它们移回主窗口，再关闭应用。')}</p>
      <div className="dialog-footer"><button type="button" className="primary-button" autoFocus onClick={() => setCloseBlocked(false)}>{t('知道了')}</button></div>
    </section></div>}
    {arrangementLimit !== null && <dialog ref={arrangementDialog} className="dialog sftp-dialog arrangement-limit-dialog" role="alertdialog" aria-labelledby="arrangement-limit-title" aria-describedby="arrangement-limit-description" onClose={() => setArrangementLimit(null)}>
      <h2 id="arrangement-limit-title">{t('窗口数量超过排列上限')}</h2>
      <p id="arrangement-limit-description">{t('当前打开了 {count} 个终端，最多可排列 {limit} 个。请关闭部分选项卡后重试。', { count: arrangementLimit, limit: maxArrangedTerminals })}</p>
      <form method="dialog" className="dialog-footer"><button className="primary-button" autoFocus>{t('知道了')}</button></form>
    </dialog>}
    {renamingTab && <div className="modal-backdrop"><form className="dialog sftp-dialog" role="dialog" aria-modal="true" aria-labelledby="rename-tab-title" onSubmit={(event) => {
      event.preventDefault();
      const title = renamingTab.title.trim();
      if (title) renameTab(renamingTab.tabId, title);
      setRenamingTab(null);
    }} onKeyDown={(event) => { if (event.key === 'Escape') setRenamingTab(null); }}>
      <h2 id="rename-tab-title">{t('重命名选项卡')}</h2>
      <label className="full-field">{t('选项卡名称')}<input autoFocus required value={renamingTab.title} onChange={(event) => setRenamingTab({ ...renamingTab, title: event.target.value })} /></label>
      <div className="dialog-footer"><button type="button" className="secondary-button" onClick={() => setRenamingTab(null)}>{t('取消')}</button><button type="submit" className="primary-button" disabled={!renamingTab.title.trim()}>{t('确定')}</button></div>
    </form></div>}
    <ExitConfirmation />
    <div className={`app-body ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <aside className="sidebar">
        <div className="sidebar-topline">
          {!collapsed && <span className="sidebar-brand-label">{t('服务器连接')}</span>}
          <button className="icon-button collapse-button" title={collapsed ? t('展开侧边栏') : t('收起侧边栏')} aria-label={collapsed ? t('展开侧边栏') : t('收起侧边栏')} onClick={() => setCollapsed(!collapsed)}>{collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}</button>
        </div>
        <div className="sidebar-tools">
          <button className="search-box" title={t('搜索服务器')} onClick={() => collapsed && focusServerSearch()}><Search size={15} />{!collapsed && <input ref={searchRef} placeholder={t('搜索服务器')} value={search} onChange={(event) => setSearch(event.target.value)} />}</button>
          <button className="icon-button add-server" title={t('添加服务器')} aria-label={t('添加服务器')} onClick={() => openCreate()}><Plus size={16} /></button>
        </div>

        {!collapsed && <div className="server-navigation">
          {favorites.length > 0 && <section className="server-section"><div className="section-title"><span>{t('收藏')}</span></div>{servers.filter((server) => favorites.includes(server.id)).map((server) => <ServerRow key={`favorite-${server.id}`} server={server} selected={selectedId === server.id} favorite onSelect={() => chooseServer(server.id)} onConnect={() => quickConnect(server)} onOpenMenu={openServerMenu} onToggleFavorite={() => toggleFavorite(server.id)} onDelete={() => setDeletingServer(server)} />)}</section>}
          <section className="server-section"><div className="section-title"><span>{t('服务器分组')}</span></div>{[...groups, { id: null, name: t('未分组'), color: '#9ca3af' }].map((group) => {
            const groupServers = filtered.filter((server) => server.groupId === group.id).sort((a, b) => a.sortOrder - b.sortOrder);
            const isCollapsed = collapsedGroups.includes(group.id ?? 'ungrouped');
            return <div className="group" key={group.id ?? 'ungrouped'}>
              <div className={`group-heading-row ${dropTarget?.id === group.id ? (dropTarget.after ? 'drop-after' : 'drop-before') : ''}`} onDragOver={(event) => { if (!group.id || !draggedGroup || draggedGroup === group.id || reordering) return; event.preventDefault(); event.dataTransfer.dropEffect = 'move'; const rect = event.currentTarget.getBoundingClientRect(); setDropTarget({ id: group.id, after: event.clientY >= rect.top + rect.height / 2 }); }} onDragLeave={() => setDropTarget(null)} onDrop={(event) => { event.preventDefault(); if (draggedGroup && group.id && dropTarget?.id === group.id) void moveGroup(draggedGroup, group.id, dropTarget.after); setDraggedGroup(null); setDropTarget(null); }}>
                <button className="group-heading" onClick={() => toggleGroup(group.id ?? 'ungrouped')} aria-expanded={!isCollapsed}><ChevronDown size={14} className={isCollapsed ? 'rotated' : ''} /><span className="group-color-dot" style={{ backgroundColor: group.color }} aria-hidden="true" /><span>{group.name}</span><span className="group-count">{groupServers.length}</span></button>
                <button type="button" className="group-add-server" title={`${t('添加服务器')} · ${group.name}`} aria-label={`${t('添加服务器')} · ${group.name}`} onClick={() => openCreate(group.id)}><Plus size={14} /></button>
                {group.id && <button className="group-drag-handle" draggable={!reordering} disabled={reordering} title={t('拖动排序，或使用上下方向键')} aria-label={`${t('调整分组')} ${group.name}`} onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', group.id!); setDraggedGroup(group.id); }} onDragEnd={() => { setDraggedGroup(null); setDropTarget(null); }} onKeyDown={(event) => { if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return; event.preventDefault(); const index = groups.findIndex((item) => item.id === group.id); const target = groups[index + (event.key === 'ArrowUp' ? -1 : 1)]; if (target) void moveGroup(group.id!, target.id, event.key === 'ArrowDown'); }}><GripVertical size={14} /></button>}
              </div>
              {!isCollapsed && groupServers.map((server) => <ServerRow key={server.id} server={server} selected={selectedId === server.id} favorite={favorites.includes(server.id)} groupId={group.id} reorderDisabled={reordering} serverDropTarget={serverDropTarget} onServerDragStart={(id, groupId) => { setDraggedServer({ id, groupId }); setServerDropTarget(null); }} onServerDragOver={(id, groupId, event) => { if (!draggedServer || draggedServer.groupId !== groupId || draggedServer.id === id || reordering) return; event.preventDefault(); event.dataTransfer.dropEffect = 'move'; const rect = event.currentTarget.getBoundingClientRect(); setServerDropTarget({ id, after: event.clientY >= rect.top + rect.height / 2 }); }} onServerDrop={(id, groupId, event) => { event.preventDefault(); if (draggedServer?.groupId === groupId && serverDropTarget?.id === id) void moveServer(draggedServer.id, id, serverDropTarget.after, groupId); setDraggedServer(null); setServerDropTarget(null); }} onServerDragEnd={() => { setDraggedServer(null); setServerDropTarget(null); }} onSelect={() => chooseServer(server.id)} onConnect={() => quickConnect(server)} onOpenMenu={openServerMenu} onToggleFavorite={() => toggleFavorite(server.id)} onDelete={() => setDeletingServer(server)} />)}
            </div>;
          })}</section>
          <div className="demo-note">{t(isDesktop() ? '双击服务器即可连接 SSH。' : '以下为示例配置；SSH 连接需要桌面版。')}</div>{(error || sshError) && <p className="connection-error" role="alert">{error || sshError}</p>}
        </div>}

        <nav className="secondary-nav" aria-label={t('工作区导航')}>
          <NavItem active={activeView === 'history'} collapsed={collapsed} label={t('历史记录')} icon={History} onClick={() => setActiveView('history')} />
          <NavItem active={activeView === 'settings'} collapsed={collapsed} label={t('设置')} icon={Settings} onClick={() => setActiveView('settings')} />
        </nav>
      </aside>

      <main className="workspace">
        <div className="tabbar">
          <button className={`connection-tab home-tab ${activeView === 'home' ? 'active' : ''}`} onClick={() => setActiveView('home')}><House size={14} />{t('概览')}</button>
          <div className="terminal-tabs" role="tablist" aria-label={t('终端标签')}>{tabs.map((tab, index) => <div className={`tab ${activeView === 'servers' && activeId === tab.id ? 'active' : ''}`} key={tab.id} onContextMenu={(event) => openTabMenu(event, tab.id)}>
            <button className="terminal-tab-select" role="tab" aria-selected={activeView === 'servers' && activeId === tab.id} onClick={() => { selectTab(tab.id); if (tab.kind === 'local') setRightPanel(null); setActiveView('servers'); }}><span className="group-color-dot" style={{ backgroundColor: tab.kind === 'ssh' ? groups.find((group) => group.id === servers.find((server) => server.id === tab.serverId)?.groupId)?.color ?? '#9ca3af' : '#9ca3af' }} aria-hidden="true" /><span>{showTabNumbers && `${index + 1}: `}{tab.title}</span></button>
            <button title={t('只关闭此终端')} aria-label={`${t('关闭终端')} ${tab.title}`} onClick={() => closeTab(tab.id)}><X size={13} /></button>
          </div>)}</div>
          <div className={`new-tab-actions${localTerminalMenu ? ' menu-open' : ''}`}>
            <button type="button" className="icon-button" title={t('新建终端 Ctrl+Shift+T')} aria-label={t('新建终端')} aria-keyshortcuts="Control+Shift+T Meta+Shift+T" onClick={createTerminal}><Plus size={15} aria-hidden="true" /></button>
            <button type="button" className="icon-button new-tab-dropdown" title={t('终端类型')} aria-label={t('终端类型')} aria-haspopup="menu" aria-expanded={localTerminalMenu !== null}
              aria-controls={localTerminalMenu ? 'new-terminal-menu' : undefined} onClick={(event) => {
                if (localTerminalMenu) { dismissLocalTerminalMenu(); return; }
                const trigger = event.currentTarget;
                const rect = trigger.getBoundingClientRect();
                const width = 200;
                const height = isDesktop() ? 112 : 42;
                setLocalTerminalMenu({
                  left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
                  top: rect.bottom + height + 8 <= window.innerHeight ? rect.bottom + 4 : Math.max(8, rect.top - height - 4),
                  trigger
                });
              }}><ChevronDown size={12} aria-hidden="true" /></button>
          </div>
        </div>
        {localTerminalMenu && <>
          <button className="tab-context-backdrop" tabIndex={-1} aria-label={t('关闭菜单')} onClick={dismissLocalTerminalMenu} />
          <div id="new-terminal-menu" className="tab-context-menu local-terminal-menu" role="menu" aria-label={t('终端类型')} style={{ left: localTerminalMenu.left, top: localTerminalMenu.top }} onKeyDown={(event) => { if (event.key === 'Escape') dismissLocalTerminalMenu(); }}>
            <button role="menuitem" autoFocus onClick={() => { setLocalTerminalMenu(null); newTerminal(); }}>{t('SSH 终端')}</button>
            {isDesktop() && <>
              <div className="tab-context-separator" />
              {localShells.map(([shell, title]) => <button key={shell} role="menuitem" onClick={() => openLocalTerminal(shell, title)}>{t('本地终端')} · {title}</button>)}
            </>}
          </div>
        </>}
        {tabMenu && <>
          <button className="tab-context-backdrop" tabIndex={-1} aria-label={t('关闭菜单')} onClick={dismissTabMenu} />
          <div className="tab-context-menu terminal-tab-menu" role="menu" aria-label={t('终端标签菜单')} style={{ left: tabMenu.x, top: tabMenu.y }} onContextMenu={(event) => event.preventDefault()}
            onKeyDown={(event) => { if (event.key === 'Escape') dismissTabMenu(); }}
            onPointerOver={(event) => { if (event.target instanceof Element && event.target.closest('button') && !event.target.closest('.tab-arrangement')) setArrangementMenuOpen(false); }}>
            <button role="menuitem" autoFocus onClick={() => { setTabMenu(null); newTerminal(); }}>{t('新建选项卡')}</button>
            <button role="menuitem" onClick={() => closeContextTabs(() => false)}>{t('关闭所有')}</button>
            <button role="menuitem" onClick={() => closeContextTabs((index) => index === tabs.findIndex((tab) => tab.id === tabMenu.tabId))}>{t('关闭其他')}</button>
            <button role="menuitem" onClick={() => closeContextTabs((index) => index <= tabs.findIndex((tab) => tab.id === tabMenu.tabId))}>{t('关闭右侧')}</button>
            <div className="tab-context-separator" />
            <div className={`tab-arrangement${tabMenu.openLeft ? ' opens-left' : ''}`} onPointerEnter={(event) => { if (event.pointerType === 'mouse') setArrangementMenuOpen(true); }}>
              <button role="menuitem" aria-haspopup="menu" aria-expanded={arrangementMenuOpen} aria-controls={arrangementMenuOpen ? 'terminal-arrangement-menu' : undefined} onClick={() => setArrangementMenuOpen(true)} onKeyDown={(event) => { if (event.key === 'ArrowRight') { event.preventDefault(); setArrangementMenuOpen(true); requestAnimationFrame(() => document.querySelector<HTMLElement>('#terminal-arrangement-menu button')?.focus()); } }}>
                {t('排列方式')}<ChevronRight size={14} aria-hidden="true" />
              </button>
              {arrangementMenuOpen && <div className="tab-arrangement-menu" id="terminal-arrangement-menu" role="menu" aria-label={t('排列方式')}>
                {terminalArrangements.map(([arrangement, label]) => <button key={arrangement} role="menuitemradio" aria-checked={terminalArrangement === arrangement} onClick={() => arrangeTerminals(arrangement)}>
                  <span>{t(label)}</span><span aria-hidden="true">{terminalArrangement === arrangement ? '✓' : ''}</span>
                </button>)}
              </div>}
            </div>
            <div className="tab-context-separator" />
            <button role="menuitem" onClick={renameContextTab}>{t('重命名')}</button>
            <div className="tab-context-separator" />
            <button role="menuitemcheckbox" aria-checked={showTabNumbers} onClick={() => setShowTabNumbers((show) => !show)}><span>{t('显示编号')}</span><span aria-hidden="true">{showTabNumbers ? '✓' : ''}</span></button>
          </div>
        </>}

        <div className="monitor-layout"><SftpWorkspace open={activeView === 'servers' && rightPanel === 'sftp'} sessionId={activeSessionId} serverName={activeServerName} servers={servers} onClose={() => setRightPanel(null)}><TerminalWorkspace theme={theme} terminalTheme={terminalTheme} servers={servers} selected={selected} visible={activeView === 'servers'} arrangement={arrangementOverLimit ? 'single' : terminalArrangement} showTabNumbers={showTabNumbers} onConfigure={() => selected ? openEdit(selected) : openCreate()} rightPanel={rightPanel} onTogglePanel={togglePanel} />{activeView === 'home' && <HomeView onCreate={openCreate} onConnect={quickConnect} onSelect={chooseServer} onSearch={focusServerSearch} onHistory={() => setActiveView('history')} onSettings={() => setActiveView('settings')} />}{activeView === 'history' && <ConnectionHistoryView servers={servers} onConnect={quickConnect} />}{activeView === 'settings' && <SettingsView theme={theme} terminalTheme={terminalTheme} onThemeChange={setTheme} onTerminalThemeChange={setTerminalTheme} language={language} onLanguageChange={setLanguage} />}</SftpWorkspace>{activeView === 'servers' && rightPanel === 'monitor' && <MonitorPanel key={activeSessionId} sessionId={activeSessionId} serverName={activeServerName} onClose={() => setRightPanel(null)} onDetach={async () => {
          if (!activeSessionId) return;
          await openMonitorWindow(activeSessionId, activeServerName, t('服务器监控'));
          setRightPanel(null);
        }} />}{activeView === 'servers' && rightPanel === 'services' && <ServicePanel key={activeSessionId} sessionId={activeSessionId} serverName={activeServerName} onClose={() => setRightPanel(null)} onDetach={async () => {
          if (!activeSessionId) return;
          await openServicesWindow(activeSessionId, activeServerName, t('服务管理'));
          setRightPanel(null);
        }} />}{activeView === 'servers' && rightPanel === 'forwarding' && activeSessionId && <ForwardingPanel key={activeSessionId} sessionId={activeSessionId} server={servers.find((server) => server.id === activeTab?.serverId) ?? null} onClose={() => setRightPanel(null)} />}</div>
        <footer className="statusbar"><span>{selected ? `${selected.username}@${selected.host}` : t('尚未连接服务器')}</span><span className="status-spacer" /><span>OneShell {version}</span></footer>
      </main>

    </div>
    {serverMenu && <>
      <button className="tab-context-backdrop" tabIndex={-1} aria-label={t('关闭菜单')} onMouseDown={(event) => event.preventDefault()} onClick={closeServerMenu} />
      <div className="tab-context-menu server-action-menu" role="group" aria-label={t('服务器操作')} style={{ left: serverMenu.left, top: serverMenu.top }}
        onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setServerMenu(null); }}
        onKeyDown={(event) => { if (event.key === 'Escape') closeServerMenu(); }}>
        <button type="button" autoFocus onClick={() => { closeServerMenu(); openEdit(serverMenu.server); }}>{t('编辑服务器')}</button>
        <button type="button" onClick={() => { closeServerMenu(); openCopy(serverMenu.server); }}>{t('复制服务器')}</button>
        <button type="button" onClick={() => void copyServerText(serverAddress(serverMenu.server))}>{t('复制 IP:PORT')}</button>
        <button type="button" onClick={() => void copyServerText(`${serverMenu.server.username}@${serverAddress(serverMenu.server)}`)}>{t('复制连接信息')}</button>
        <div className="tab-context-separator" />
        <button type="button" onClick={() => { closeServerMenu(); toggleFavorite(serverMenu.server.id); }}>{serverMenu && favorites.includes(serverMenu.server.id) ? t('取消收藏') : t('收藏服务器')}</button>
        <button type="button" onClick={() => { closeServerMenu(); setDeletingServer(serverMenu.server); }}>{t('删除服务器')}</button>
      </div>
    </>}
    <HostKeyDialog />
    {serverForm && <ServerDialog initial={serverForm.initial} editing={Boolean(editingId)} serverId={editingId} onClose={closeServerForm} onSave={save} onDelete={editingId ? () => {
      const server = servers.find((item) => item.id === editingId);
      if (server) setDeletingServer(server);
    } : undefined} />}
    {deletingServer && <ServerDeleteDialog server={deletingServer} onCancel={() => setDeletingServer(null)} onConfirm={async () => {
      await remove(deletingServer.id);
      const state = useServerStore.getState();
      if (state.servers.some((server) => server.id === deletingServer.id)) {
        throw new Error(state.error ?? t('操作失败，请稍后重试'));
      }
      if (editingId === deletingServer.id) closeServerForm();
      setDeletingServer(null);
    }} />}
  </div>;
}

function NavItem({ active, collapsed, label, icon: Icon, onClick }: { active: boolean; collapsed: boolean; label: string; icon: typeof FolderTree; onClick: () => void }) { return <button className={`nav-item ${active ? 'active' : ''}`} title={collapsed ? label : undefined} onClick={onClick}><Icon size={16} />{!collapsed && <span>{label}</span>}</button>; }

function ServerRow({ server, selected, favorite, groupId, reorderDisabled = false, serverDropTarget, onServerDragStart, onServerDragOver, onServerDrop, onServerDragEnd, onSelect, onConnect, onOpenMenu, onToggleFavorite, onDelete }: {
  server: Server; selected: boolean; favorite: boolean; onSelect: () => void; onConnect: () => void;
  groupId?: string | null; reorderDisabled?: boolean; serverDropTarget?: { id: string; after: boolean } | null;
  onServerDragStart?: (id: string, groupId: string | null) => void;
  onServerDragOver?: (id: string, groupId: string | null, event: DragEvent<HTMLDivElement>) => void;
  onServerDrop?: (id: string, groupId: string | null, event: DragEvent<HTMLDivElement>) => void;
  onServerDragEnd?: () => void;
  onOpenMenu: (server: Server, trigger: HTMLElement, position?: { left: number; top: number }) => void; onToggleFavorite: () => void; onDelete: () => void;
}) {
  const { t } = useI18n();
  const sessions = useSshStore((s) => s.sessions);
  const connected = Object.values(sessions).some((s) => s.serverId === server.id && s.status === 'connected');
  const connecting = Object.values(sessions).some((s) => s.serverId === server.id && activeSession(s));
  const reorderable = groupId !== undefined && Boolean(onServerDragStart);
  const dropPosition = serverDropTarget?.id === server.id ? (serverDropTarget.after ? ' drop-after' : ' drop-before') : '';
  return <div className={`server-row ${selected ? 'selected' : ''}${dropPosition}`} draggable={reorderable && !reorderDisabled} onDragStart={(event) => {
    if (!reorderable) return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', server.id);
    onServerDragStart?.(server.id, groupId ?? null);
  }} onDragOver={(event) => onServerDragOver?.(server.id, groupId ?? null, event)} onDrop={(event) => onServerDrop?.(server.id, groupId ?? null, event)} onDragEnd={onServerDragEnd} onContextMenu={(event) => {
    event.preventDefault();
    event.stopPropagation();
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.server-select') ?? event.currentTarget;
    onOpenMenu(server, trigger, { left: event.clientX, top: event.clientY });
  }}>
    <button className="server-select" onClick={onSelect} onDoubleClick={onConnect} title={t('双击连接服务器')}><span className={`status-dot ${connected ? 'connected' : connecting ? 'connecting' : ''}`} /><span className="server-copy"><strong>{server.name}</strong><small>{server.username}@{server.host}</small></span></button>
    <div className="server-actions">
      <button className={`row-action favorite-action ${favorite ? 'is-favorite' : ''}`} title={favorite ? t('取消收藏') : t('收藏服务器')} aria-label={favorite ? t('取消收藏') : t('收藏服务器')} onClick={onToggleFavorite}><Star size={13} fill={favorite ? 'currentColor' : 'none'} /></button>
      <button className="row-action delete-action" title={t('删除服务器')} aria-label={t('删除服务器')} onClick={onDelete}><X size={14} /></button>
      {reorderable && <span className="server-drag-handle" title={t('拖动排序，或使用上下方向键')} aria-hidden="true"><GripVertical size={14} /></span>}
    </div>
  </div>;
}

function SettingsView({ theme, terminalTheme, onThemeChange, onTerminalThemeChange, language, onLanguageChange }: { theme: Theme; terminalTheme: TerminalThemeId; onThemeChange: (theme: Theme) => void; onTerminalThemeChange: (theme: TerminalThemeId) => void; language: 'zh-CN' | 'en-US'; onLanguageChange: (language: 'zh-CN' | 'en-US') => void }) {
  const { t } = useI18n();
  const { position, setPosition } = useSftpSettings();
  const { reconnectPolicy, setReconnectPolicy } = useSshStore();
  return <div className="settings-view">
    <div className="settings-header"><span className="eyebrow">{t('应用')}</span><h1>{t('设置')}</h1><p>{t('管理 OneShell 工作区。')}</p></div>
    <div className="settings-section"><div><h3>{t('语言')}</h3><p>{t('选择界面显示语言。')}</p></div><div className="sftp-settings-control"><select aria-label={t('语言')} value={language} onChange={(event) => onLanguageChange(event.target.value as 'zh-CN' | 'en-US')}><option value="zh-CN">{t('中文')}</option><option value="en-US">English</option></select></div></div>
    <div className="settings-section"><div><h3>{t('外观')}</h3><p>{t('选择工作区主题。')}</p></div><div className="sftp-settings-control"><select aria-label={t('外观主题')} value={theme} onChange={(event) => onThemeChange(event.target.value as Theme)}>{themes.map((preset) => <option key={preset} value={preset}>{t(themeLabels[preset])}</option>)}</select></div></div>
    <div className="settings-section"><div><h3>{t('终端配色')}</h3><p>{t('选择终端颜色；跟随应用时使用工作区主题对应的终端配色。')}</p></div><div className="sftp-settings-control"><select aria-label={t('终端配色')} value={terminalTheme} onChange={(event) => onTerminalThemeChange(event.target.value as TerminalThemeId)}><optgroup label={t('跟随应用')}><option value="follow-app">{t('跟随应用')}</option></optgroup><optgroup label={t('经典')}><option value="classic-light">{t('经典浅色')}</option><option value="classic-dark">{t('经典暗色')}</option></optgroup><optgroup label={t('彩色预设')}>{terminalThemeOptions.slice(3).map((preset) => <option key={preset} value={preset}>{preset === 'solarized-dark' ? 'Solarized Dark' : preset[0].toUpperCase() + preset.slice(1)}</option>)}</optgroup></select></div></div>
    <div className="settings-section"><div><h3>{t('SFTP 默认打开位置')}</h3><p>{t('选择文件管理打开在右侧、下方或独立窗口。')}</p></div><div className="sftp-settings-control"><select aria-label={t('SFTP 默认打开位置')} value={position} onChange={(event) => setPosition(event.target.value as SftpPosition)}><option value="right">{t('右侧')}</option><option value="bottom">{t('下方')}</option><option value="window">{t('新窗口')}</option></select></div></div>
    <div className="settings-section"><div><h3>SSH 断线重连</h3><p>连接断开后自动尝试恢复，普通 Shell 命令可能已经结束。</p></div><div className="sftp-settings-control reconnect-control"><label className="reconnect-enabled"><input type="checkbox" checked={reconnectPolicy.enabled} onChange={(event) => setReconnectPolicy({ ...reconnectPolicy, enabled: event.target.checked })} />启用</label><label>最大次数 <input aria-label="最大重连次数" type="number" min={1} max={20} value={reconnectPolicy.maxAttempts} onChange={(event) => setReconnectPolicy({ ...reconnectPolicy, maxAttempts: Number(event.target.value) })} /></label><label>初始间隔（毫秒） <input aria-label="初始重连间隔" type="number" min={500} max={60000} step={500} value={reconnectPolicy.baseDelayMs} onChange={(event) => setReconnectPolicy({ ...reconnectPolicy, baseDelayMs: Number(event.target.value) })} /></label></div></div>
    <QuickCommandSettings />
    <GroupSettings />
  </div>;
}

export default function App() {
  const params = new URLSearchParams(window.location.search);
  if (params.has('quickCommandAdd')) return <QuickCommandEditorWindow />;
  return params.has('quickCommands') ? <QuickCommandSettings standalone /> : <MainApp />;
}


