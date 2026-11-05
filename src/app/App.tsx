import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ChevronDown, ChevronLeft, ChevronRight, FolderTree, History, Monitor, Moon, MoreHorizontal, Plus, Search, Settings, Star, Sun, Terminal, X } from 'lucide-react';
import type { Server } from '@/domain/entities/server';
import type { ServerFormValues } from '@/application/dto/server-form';
import { useServerStore } from '@/presentation/stores/server-store';
import { checkAppHealth } from '@/application/use-cases/app-health';
import { HostKeyDialog } from '@/presentation/components/ConnectionPanel';
import { TerminalWorkspace } from '@/presentation/components/TerminalWorkspace';
import { WindowControls } from '@/presentation/components/WindowControls';
import { SftpWorkspace } from '@/presentation/components/SftpWorkspace';
import { useTransferStore } from '@/presentation/stores/transfer-store';
import { useUploadStore } from '@/presentation/stores/upload-store';
import { useTerminalStore } from '@/presentation/stores/terminal-store';
import { terminalShortcut } from '@/presentation/terminal-shortcuts';
import { toggleFullscreen } from '@/infrastructure/api/terminal-api';
import { ServerDialog } from '@/presentation/components/ServerDialog';
import { activeSession, useSshStore } from '@/presentation/stores/ssh-store';
import { isDesktop, errorMessage } from '@/infrastructure/api/ssh-api';
import appIcon from '@/assets/app-icon.png';

type ActiveView = 'servers' | 'files' | 'monitor' | 'history' | 'settings';
type Theme = 'light' | 'dark';

const emptyForm: ServerFormValues = { name: '', host: '', port: 22, username: '', authType: 'password', groupId: 'production', remark: '' };

function App() {
  const [activeView, setActiveView] = useState<ActiveView>('servers');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Server | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [rightPanel, setRightPanel] = useState<'sftp' | 'monitor' | null>(null);
  const [collapsed, setCollapsed] = useState(() => window.matchMedia('(max-width: 640px)').matches);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const [theme, setTheme] = useState<Theme>(() => localStorage.getItem('oneshell-theme') === 'dark' ? 'dark' : 'light');
  const searchRef = useRef<HTMLInputElement>(null);
  const { servers, groups, selectedId, select, add, update, remove, load, error } = useServerStore();
  const [sshError, setSshError] = useState<string | null>(null);
  const reportWindowError = useCallback((error: unknown) => setSshError(errorMessage(error)), []);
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
  const filtered = useMemo(() => servers.filter((server) => `${server.name} ${server.host} ${server.username}`.toLowerCase().includes(search.toLowerCase())), [servers, search]);
  const selected = servers.find((server) => server.id === selectedId) ?? null;
  const { tabs, activeId, select: selectTab, remove: closeTab, next: nextTab, open: openTerminal } = useTerminalStore();
  const sftpSessionId = tabs.find((tab) => tab.id === activeId)?.sessionId ?? null;
  const newTerminal = () => {
    const active = tabs.find((tab) => tab.id === activeId);
    const server = servers.find((s) => s.id === (active?.serverId ?? selectedId));
    if (!server) { selectTab(null); setActiveView('servers'); return; }
    const connected = Object.values(useSshStore.getState().sessions).find((s) => s.serverId === server.id && s.status === 'connected');
    if (connected) openTerminal(connected.sessionId, server.id, server.name);
    else void useSshStore.getState().connect(server.id);
    setActiveView('servers');
  };
  const chooseServer = (id: string) => { select(id); selectTab(null); setActiveView('servers'); };

  useEffect(() => {
    localStorage.setItem('oneshell-theme', theme);
  }, [theme]);

  const openCreate = () => { setEditing(null); setShowForm(true); };
  const openEdit = (server: Server) => { setEditing(server); setShowForm(true); };
  const focusServerSearch = () => { setActiveView('servers'); setCollapsed(false); requestAnimationFrame(() => searchRef.current?.focus()); };
  const save = async (values: ServerFormValues) => { await (editing ? update(editing.id, values) : add(values)); setShowForm(false); };
  const toggleFavorite = (id: string) => setFavorites((current) => current.includes(id) ? current.filter((favorite) => favorite !== id) : [...current, id]);
  const toggleGroup = (id: string) => setCollapsedGroups((current) => current.includes(id) ? current.filter((group) => group !== id) : [...current, id]);

  return <div className="app-shell" data-theme={theme} onKeyDownCapture={(event) => {
    const target = event.target instanceof Element ? event.target : null;
    const editingField = Boolean(target?.closest('input, textarea, select, [contenteditable="true"]')) && !target?.closest('.xterm');
    const action = terminalShortcut(event.nativeEvent, editingField || showForm || Boolean(target?.closest('[role="dialog"]')));
    if (!action) return;
    event.preventDefault(); event.stopPropagation();
    if (action === 'new') newTerminal();
    if (action === 'close' && activeId) closeTab(activeId);
    if (action === 'next') { nextTab(); setActiveView('servers'); }
    if (action === 'files' || action === 'monitor') setRightPanel(action === 'files' ? 'sftp' : 'monitor');
    if (action === 'fullscreen') void toggleFullscreen().catch((e: unknown) => setSshError(errorMessage(e)));
  }}>
    <header className="topbar" data-tauri-drag-region>
      <div className="brand"><img className="brand-mark" src={appIcon} alt="" width={21} height={21} /><span>OneShell</span></div>
      <span className="topbar-divider" />
      <div className="workspace-title">个人工作区</div>
      <button className="global-search" onClick={focusServerSearch}><Search size={14} /><span>搜索服务器</span></button>
      <button className="icon-button theme-toggle" title={`切换为${theme === 'dark' ? '浅色' : '暗色'}主题`} aria-label={`切换为${theme === 'dark' ? '浅色' : '暗色'}主题`} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}</button>
      <button className="icon-button top-settings" title="设置" aria-label="设置" onClick={() => setActiveView('settings')}><Settings size={16} /></button>
      <WindowControls onError={reportWindowError} />
    </header>

    <div className={`app-body ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <aside className="sidebar">
        <div className="sidebar-topline">
          {!collapsed && <span className="sidebar-brand-label">服务器连接</span>}
          <button className="icon-button collapse-button" title={collapsed ? '展开侧边栏' : '收起侧边栏'} aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'} onClick={() => setCollapsed(!collapsed)}>{collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}</button>
        </div>
        <div className="sidebar-tools">
          <button className="search-box" title="搜索服务器" onClick={() => collapsed && focusServerSearch()}><Search size={15} />{!collapsed && <input ref={searchRef} placeholder="搜索服务器" value={search} onChange={(event) => setSearch(event.target.value)} />}</button>
          <button className="icon-button add-server" title="添加服务器" aria-label="添加服务器" onClick={openCreate}><Plus size={16} /></button>
        </div>

        {!collapsed && <div className="server-navigation">
          {favorites.length > 0 && <section className="server-section"><div className="section-title"><span>收藏</span></div>{servers.filter((server) => favorites.includes(server.id)).map((server) => <ServerRow key={`favorite-${server.id}`} server={server} selected={selectedId === server.id} favorite onSelect={() => chooseServer(server.id)} onEdit={() => openEdit(server)} onToggleFavorite={() => toggleFavorite(server.id)} onDelete={() => remove(server.id)} />)}</section>}
          <section className="server-section"><div className="section-title"><span>服务器分组</span><span className="demo-label">{isDesktop() ? '本地配置' : '演示'}</span></div>{[...groups, { id: null, name: '未分组' }].map((group) => {
            const groupServers = filtered.filter((server) => server.groupId === group.id);
            const isCollapsed = collapsedGroups.includes(group.id ?? 'ungrouped');
            return <div className="group" key={group.id ?? 'ungrouped'}>
              <button className="group-heading" onClick={() => toggleGroup(group.id ?? 'ungrouped')} aria-expanded={!isCollapsed}><ChevronDown size={14} className={isCollapsed ? 'rotated' : ''} /><span>{group.name}</span><span className="group-count">{groupServers.length}</span></button>
              {!isCollapsed && groupServers.map((server) => <ServerRow key={server.id} server={server} selected={selectedId === server.id} favorite={favorites.includes(server.id)} onSelect={() => chooseServer(server.id)} onEdit={() => openEdit(server)} onToggleFavorite={() => toggleFavorite(server.id)} onDelete={() => remove(server.id)} />)}
            </div>;
          })}</section>
          <div className="demo-note">{isDesktop() ? '选择服务器后点击连接 SSH。' : '以下为示例配置；SSH 连接需要桌面版。'}</div>{(error || sshError) && <p className="connection-error" role="alert">{error || sshError}</p>}
        </div>}

        <nav className="secondary-nav" aria-label="工作区导航">
          <NavItem active={rightPanel === 'sftp'} collapsed={collapsed} label="文件" icon={FolderTree} onClick={() => setRightPanel('sftp')} />
          <NavItem active={activeView === 'monitor'} collapsed={collapsed} label="监控" icon={Activity} onClick={() => setActiveView('monitor')} />
          <NavItem active={activeView === 'history'} collapsed={collapsed} label="历史记录" icon={History} onClick={() => setActiveView('history')} />
          <NavItem active={activeView === 'settings'} collapsed={collapsed} label="设置" icon={Settings} onClick={() => setActiveView('settings')} />
        </nav>
      </aside>

      <main className="workspace">
        <div className="tabbar">
          <button className={`connection-tab ${activeId === null ? 'active' : ''}`} onClick={() => { selectTab(null); setActiveView('servers'); }}>服务器</button>
          <div className="terminal-tabs" role="tablist" aria-label="终端标签">{tabs.map((tab) => <div className={`tab ${activeId === tab.id ? 'active' : ''}`} key={tab.id}>
            <button className="terminal-tab-select" role="tab" aria-selected={activeId === tab.id} onClick={() => { selectTab(tab.id); setActiveView('servers'); }}><Terminal size={14} /><span>{tab.title}</span></button>
            <button title="只关闭此终端" aria-label={`关闭终端 ${tab.title}`} onClick={() => closeTab(tab.id)}><X size={13} /></button>
          </div>)}</div>
          <button className="new-tab icon-button" title="新建终端 Ctrl+Shift+T" aria-label="新建终端" onClick={newTerminal}><Plus size={15} /></button>
          <div className="tab-spacer" />
          <button className={`tool-toggle ${rightPanel === 'sftp' ? 'active' : ''}`} title="SFTP 文件管理" onClick={() => setRightPanel(rightPanel === 'sftp' ? null : 'sftp')}><FolderTree size={14} /><span>SFTP</span></button>
          <button className={`tool-toggle ${rightPanel === 'monitor' ? 'active' : ''}`} title="服务器监控" onClick={() => setRightPanel(rightPanel === 'monitor' ? null : 'monitor')}><Monitor size={14} /><span>监控</span></button>
        </div>

        <SftpWorkspace open={rightPanel === 'sftp'} sessionId={sftpSessionId} servers={servers} onClose={() => setRightPanel(null)}><TerminalWorkspace servers={servers} selected={selected} visible={activeView === 'servers'} onConfigure={() => selected ? openEdit(selected) : openCreate()} onPanel={setRightPanel} />{activeView === 'settings' ? <SettingsView theme={theme} onThemeChange={setTheme} /> : activeView !== 'servers' ? <EmptyView title={activeView === 'files' ? '文件' : activeView === 'monitor' ? '监控' : '历史记录'} icon={activeView === 'files' ? FolderTree : activeView === 'monitor' ? Monitor : History} /> : null}</SftpWorkspace>
        <footer className="statusbar"><span><span className="status-dot" />就绪</span><span>{selected ? `${selected.username}@${selected.host}` : '尚未连接服务器'}</span><span className="status-spacer" /><span>OneShell 0.1.0</span></footer>
      </main>

      {rightPanel === 'monitor' && <><button className="drawer-scrim" aria-label="关闭面板" onClick={() => setRightPanel(null)} /><aside className="right-panel"><div className="panel-heading"><span>服务器监控</span><button className="icon-button" title="关闭面板" aria-label="关闭面板" onClick={() => setRightPanel(null)}><X size={15} /></button></div><MonitorPanel /></aside></>}
    </div>
    <HostKeyDialog />{showForm && <ServerDialog initial={editing ? { name: editing.name, host: editing.host, port: editing.port, username: editing.username, authType: editing.authType, groupId: editing.groupId, remark: editing.remark ?? '', privateKeyPath: editing.privateKeyPath } : emptyForm} editing={Boolean(editing)} onClose={() => setShowForm(false)} onSave={save} onDelete={editing ? () => { remove(editing.id); setShowForm(false); } : undefined} />}
  </div>;
}

function NavItem({ active, collapsed, label, icon: Icon, onClick }: { active: boolean; collapsed: boolean; label: string; icon: typeof FolderTree; onClick: () => void }) { return <button className={`nav-item ${active ? 'active' : ''}`} title={collapsed ? label : undefined} onClick={onClick}><Icon size={16} />{!collapsed && <span>{label}</span>}</button>; }

function ServerRow({ server, selected, favorite, onSelect, onEdit, onToggleFavorite, onDelete }: { server: Server; selected: boolean; favorite: boolean; onSelect: () => void; onEdit: () => void; onToggleFavorite: () => void; onDelete: () => void }) {
  const sessions = useSshStore((s) => s.sessions);
  const connected = Object.values(sessions).some((s) => s.serverId === server.id && s.status === 'connected');
  const connecting = Object.values(sessions).some((s) => s.serverId === server.id && activeSession(s));
  return <div className={`server-row ${selected ? 'selected' : ''}`}><button className="server-select" onClick={onSelect}><span className={`status-dot ${connected ? 'connected' : connecting ? 'connecting' : ''}`} /><span className="server-copy"><strong>{server.name}</strong><small>{server.username}@{server.host}</small></span></button><div className="server-actions"><button className={`row-action favorite-action ${favorite ? 'is-favorite' : ''}`} title={favorite ? '取消收藏' : '收藏服务器'} aria-label={favorite ? '取消收藏' : '收藏服务器'} onClick={onToggleFavorite}><Star size={13} fill={favorite ? 'currentColor' : 'none'} /></button><button className="row-action" title="编辑服务器" aria-label="编辑服务器" onClick={onEdit}><MoreHorizontal size={15} /></button><button className="row-action delete-action" title="删除服务器" aria-label="删除服务器" onClick={onDelete}><X size={14} /></button></div></div>;
}

function EmptyView({ title, icon: Icon }: { title: string; icon: typeof FolderTree }) { return <div className="empty-view"><Icon size={23} /><h2>{title}</h2><p>该功能将在后续版本中提供。</p></div>; }
function MonitorPanel() { return <div className="panel-placeholder"><div className="panel-icon"><Activity size={17} /></div><strong>服务器指标</strong><span>服务器监控将在阶段五实现，当前不采集指标。</span>{[['CPU', 'CPU'], ['内存', 'Memory'], ['磁盘', 'Disk'], ['网络', 'Network']].map(([label, key]) => <div className="metric" key={key}><span>{label}</span><span className="metric-value">—</span></div>)}</div>; }
function SettingsView({ theme, onThemeChange }: { theme: Theme; onThemeChange: (theme: Theme) => void }) { const [health, setHealth] = useState<string>('尚未检查'); const check = async () => { try { const result = await checkAppHealth(); setHealth(`${result.appName} ${result.version}`); } catch { setHealth('IPC 暂不可用'); } }; return <div className="settings-view"><div className="settings-header"><span className="eyebrow">应用</span><h1>设置</h1><p>管理 OneShell 工作区。</p></div><div className="settings-section"><div><h3>后端状态</h3><p>检查桌面端通信状态。</p></div><div className="health-control"><span className="health-status"><span className="status-dot" />{health}</span><button className="secondary-button" onClick={check}>运行检查</button></div></div><div className="settings-section"><div><h3>外观</h3><p>选择工作区主题。</p></div><div className="theme-switch" role="group" aria-label="外观主题"><button className={theme === 'light' ? 'selected' : ''} aria-pressed={theme === 'light'} onClick={() => onThemeChange('light')}><Sun size={14} /><span>浅色</span></button><button className={theme === 'dark' ? 'selected' : ''} aria-pressed={theme === 'dark'} onClick={() => onThemeChange('dark')}><Moon size={14} /><span>暗色</span></button></div></div></div>; }

export default App;


