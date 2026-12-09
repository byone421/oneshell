import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/presentation/i18n';
import { useQuickCommandStore } from '@/presentation/stores/quick-command-store';
import { useServerStore } from '@/presentation/stores/server-store';
import { windowApi } from '@/infrastructure/api/window-api';
import { useTheme } from '@/presentation/use-theme';
import { ChevronDown, ChevronRight, Folder, GripVertical, Plus, Search, SquareTerminal } from 'lucide-react';

export function QuickCommandSettings({ standalone = false }: { standalone?: boolean }) {
  const { t } = useI18n();
  const [theme] = useTheme();
  const { commands, groupOrder, remove, reorderGroups } = useQuickCommandStore();
  const servers = useServerStore((state) => state.servers);
  const [query, setQuery] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const [mode, setMode] = useState<'manage' | 'use'>(() => localStorage.getItem('oneshell-quick-command-mode') === 'manage' ? 'manage' : 'use');
  const [serverId, setServerId] = useState(() => localStorage.getItem('oneshell-quick-command-server') || '');
  const [draggedGroup, setDraggedGroup] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ group: string; after: boolean } | null>(null);
  useEffect(() => {
    void useServerStore.getState().load();
    const syncWindow = (event: StorageEvent) => {
      if (event.key === 'oneshell-quick-command-mode') setMode(event.newValue === 'manage' ? 'manage' : 'use');
      if (event.key === 'oneshell-quick-command-server') setServerId(event.newValue ?? '');
    };
    window.addEventListener('storage', syncWindow);
    return () => window.removeEventListener('storage', syncWindow);
  }, []);
  useEffect(() => {
    if (!standalone) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void windowApi.onQuickCommandsClose().then((unlisten) => { if (disposed) unlisten(); else stop = unlisten; });
    return () => { disposed = true; stop?.(); };
  }, [standalone]);
  const visible = useMemo(() => commands.filter((item) => (mode === 'manage' || !serverId || !item.serverId || item.serverId === serverId) && `${item.name} ${item.group} ${item.command}`.toLowerCase().includes(query.toLowerCase())), [commands, mode, query, serverId]);
  const allGroups = useMemo(() => [...new Set(commands.map((item) => item.group.trim()))], [commands]);
  const groups = useMemo(() => {
    const present = [...new Set(visible.map((item) => item.group.trim()))];
    return present.sort((left, right) => {
      const leftIndex = groupOrder.indexOf(left);
      const rightIndex = groupOrder.indexOf(right);
      if (leftIndex < 0 && rightIndex < 0) return present.indexOf(left) - present.indexOf(right);
      if (leftIndex < 0) return 1;
      if (rightIndex < 0) return -1;
      return leftIndex - rightIndex;
    });
  }, [visible, groupOrder]);
  const moveGroup = (source: string, target: string, after: boolean) => {
    const ordered = [...allGroups].sort((left, right) => {
      const leftIndex = groupOrder.indexOf(left);
      const rightIndex = groupOrder.indexOf(right);
      if (leftIndex < 0 && rightIndex < 0) return allGroups.indexOf(left) - allGroups.indexOf(right);
      if (leftIndex < 0) return 1;
      if (rightIndex < 0) return -1;
      return leftIndex - rightIndex;
    });
    const sourceIndex = ordered.indexOf(source);
    const targetIndex = ordered.indexOf(target);
    if (sourceIndex < 0 || targetIndex < 0 || source === target) return;
    ordered.splice(sourceIndex, 1);
    ordered.splice(ordered.indexOf(target) + (after ? 1 : 0), 0, source);
    reorderGroups([...ordered, ...groupOrder.filter((group) => !ordered.includes(group))]);
  };
  const content = <section className="quick-command-settings" aria-labelledby="quick-command-settings-title">
    <div className="quick-command-heading"><div><h3 id="quick-command-settings-title">{t('快捷指令')}</h3><p>{t('按分组管理命令，并可限定使用服务器。')}</p></div></div>
    <label className="quick-command-search"><Search size={17} aria-hidden="true" /><input aria-label={t('搜索快捷指令')} placeholder={t('搜索快捷指令')} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    <div className="quick-command-group-controls"><button className="primary-button quick-command-add-button" type="button" onClick={() => void windowApi.openQuickCommandEditor()}><Plus size={14} />{t('新增快捷指令')}</button><span /> <button className="secondary-button" type="button" disabled={!groups.length || !groups.some((group) => collapsedGroups.includes(group))} onClick={() => setCollapsedGroups([])}><ChevronDown size={13} />{t('展开所有分组')}</button><button className="secondary-button" type="button" disabled={!groups.length || groups.every((group) => collapsedGroups.includes(group))} onClick={() => setCollapsedGroups(groups)}><ChevronRight size={13} />{t('折叠所有分组')}</button></div>
    {groups.length === 0 && <p className="quick-command-empty-state">{commands.length === 0 ? t('暂无快捷指令') : query.trim() ? t('没有匹配的快捷指令。') : t('当前服务器暂无可用快捷指令。')}</p>}
    {groups.map((group) => { const expanded = !collapsedGroups.includes(group); const groupCommands = visible.filter((item) => item.group.trim() === group); const displayedGroup = group || t('未分组'); return <div className={`quick-command-group${dropTarget?.group === group ? (dropTarget.after ? ' drop-after' : ' drop-before') : ''}`} key={group} onDragOver={(event) => { if (mode !== 'manage' || draggedGroup === null || draggedGroup === group) return; event.preventDefault(); event.dataTransfer.dropEffect = 'move'; const rect = event.currentTarget.getBoundingClientRect(); setDropTarget({ group, after: event.clientY >= rect.top + rect.height / 2 }); }} onDragLeave={() => setDropTarget(null)} onDrop={(event) => { event.preventDefault(); if (draggedGroup !== null && dropTarget?.group === group) moveGroup(draggedGroup, group, dropTarget.after); setDraggedGroup(null); setDropTarget(null); }}><div className="quick-command-group-heading"><button className="quick-command-group-toggle" type="button" aria-expanded={expanded} onClick={() => setCollapsedGroups((current) => current.includes(group) ? current.filter((item) => item !== group) : [...current, group])}>{expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}<Folder size={16} aria-hidden="true" /><span>{displayedGroup}</span><small>{groupCommands.length}</small></button>{mode === 'manage' && <button className="quick-command-group-drag" type="button" draggable title={t('拖动排序，或使用上下方向键')} aria-label={`${t('调整分组')} ${displayedGroup}`} onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', group); setDraggedGroup(group); }} onDragEnd={() => { setDraggedGroup(null); setDropTarget(null); }} onKeyDown={(event) => { if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return; event.preventDefault(); const index = groups.indexOf(group); const target = groups[index + (event.key === 'ArrowUp' ? -1 : 1)]; if (target !== undefined) moveGroup(group, target, event.key === 'ArrowDown'); }}><GripVertical size={14} /></button>}</div>{expanded && groupCommands.map((item) => <div className="quick-command-row" key={item.id}>
      <SquareTerminal className="quick-command-row-icon" size={21} aria-hidden="true" />
      <button className="quick-command-use" type="button" onClick={() => { localStorage.setItem('oneshell-quick-command-selected', JSON.stringify({ item, selectedAt: Date.now() })); if (mode === 'use') void windowApi.closeQuickCommands(); }}><strong>{item.name}</strong><code>{item.command}</code></button>
      <small className="quick-command-server">{item.serverId ? servers.find((server) => server.id === item.serverId)?.name ?? t('指定服务器') : t('全部服务器')}</small>
      <div><button className="secondary-button" type="button" onClick={() => void windowApi.openQuickCommandEditor(item.id)}>{t('编辑')}</button><button className="danger-button" type="button" onClick={() => remove(item.id)}>{t('删除')}</button></div>
    </div>)}</div>; })}
  </section>;
  if (!standalone) return <div className="settings-section quick-command-entry"><div><h3>{t('快捷指令')}</h3><p>{t('保存常用命令，连接服务器后可从终端命令栏插入。')}</p></div><button className="secondary-button" onClick={() => void windowApi.openQuickCommands('manage')}>{t('管理快捷指令')}</button></div>;
  return <main className="quick-command-window" data-theme={theme}>{content}</main>;
}
