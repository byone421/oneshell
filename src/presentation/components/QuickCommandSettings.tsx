import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/presentation/i18n';
import { useQuickCommandStore, type QuickCommand } from '@/presentation/stores/quick-command-store';
import { useServerStore } from '@/presentation/stores/server-store';
import { windowApi } from '@/infrastructure/api/window-api';
import { ChevronDown, ChevronRight, Plus, Search } from 'lucide-react';

const empty: QuickCommand = { id: '', name: '', group: '', command: '', serverId: null };

export function QuickCommandSettings({ standalone = false }: { standalone?: boolean }) {
  const { t } = useI18n();
  const { commands, save, remove } = useQuickCommandStore();
  const servers = useServerStore((state) => state.servers);
  const [draft, setDraft] = useState<QuickCommand>(empty);
  const [query, setQuery] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<string[]>([]);
  const [mode, setMode] = useState<'manage' | 'use'>(() => localStorage.getItem('oneshell-quick-command-mode') === 'manage' ? 'manage' : 'use');
  const [serverId, setServerId] = useState(() => localStorage.getItem('oneshell-quick-command-server') || '');
  useEffect(() => {
    void useServerStore.getState().load();
    const syncWindow = (event: StorageEvent) => {
      if (event.key === 'oneshell-quick-command-mode') setMode(event.newValue === 'manage' ? 'manage' : 'use');
      if (event.key === 'oneshell-quick-command-server') setServerId(event.newValue ?? '');
    };
    window.addEventListener('storage', syncWindow);
    return () => window.removeEventListener('storage', syncWindow);
  }, []);
  const visible = useMemo(() => commands.filter((item) => (mode === 'manage' || !serverId || !item.serverId || item.serverId === serverId) && `${item.name} ${item.group} ${item.command}`.toLowerCase().includes(query.toLowerCase())), [commands, mode, query, serverId]);
  const groups = useMemo(() => [...new Set(visible.map((item) => item.group.trim() || t('未分组')))], [visible, t]);
  const content = <section className="quick-command-settings" aria-labelledby="quick-command-settings-title">
    <div className="quick-command-heading"><div><h3 id="quick-command-settings-title">{t('快捷指令')}</h3><p>{t('按分组管理命令，并可限定使用服务器。')}</p></div></div>
    <label className="quick-command-search"><Search size={17} aria-hidden="true" /><input aria-label={t('搜索快捷指令')} placeholder={t('搜索快捷指令')} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
    <div className="quick-command-group-controls">{mode === 'manage' && <button className="primary-button quick-command-add-button" type="button" onClick={() => void windowApi.openQuickCommandEditor()}><Plus size={14} />{t('新增快捷指令')}</button>}<span /> <button className="secondary-button" type="button" disabled={!groups.length || !groups.some((group) => collapsedGroups.includes(group))} onClick={() => setCollapsedGroups([])}>{t('展开所有分组')}</button><button className="secondary-button" type="button" disabled={!groups.length || groups.every((group) => collapsedGroups.includes(group))} onClick={() => setCollapsedGroups(groups)}>{t('折叠所有分组')}</button></div>
    {groups.length === 0 && <p className="quick-command-empty-state">{commands.length === 0 ? t('还没有快捷指令，请前往设置配置添加。') : query.trim() ? t('没有匹配的快捷指令。') : t('当前服务器暂无可用快捷指令。')}</p>}
    {groups.map((group) => { const expanded = !collapsedGroups.includes(group); const groupCommands = visible.filter((item) => (item.group.trim() || t('未分组')) === group); return <div className="quick-command-group" key={group}><button className="quick-command-group-toggle" type="button" aria-expanded={expanded} onClick={() => setCollapsedGroups((current) => current.includes(group) ? current.filter((item) => item !== group) : [...current, group])}>{expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}<span>{group}</span><small>{groupCommands.length}</small></button>{expanded && groupCommands.map((item) => <div className="quick-command-row" key={item.id}>
      <button className="quick-command-use" type="button" onClick={() => { localStorage.setItem('oneshell-quick-command-selected', JSON.stringify({ item, selectedAt: Date.now() })); void windowApi.destroy(); }}><strong>{item.name}</strong><code>{item.command}</code></button>
      <small>{item.serverId ? servers.find((server) => server.id === item.serverId)?.name ?? t('指定服务器') : t('全部服务器')}</small>
      {mode === 'manage' && <div><button className="secondary-button" type="button" onClick={() => setDraft(item)}>{t('编辑')}</button><button className="danger-button" type="button" onClick={() => { remove(item.id); if (draft.id === item.id) setDraft(empty); }}>{t('删除')}</button></div>}
    </div>)}</div>; })}
    {mode === 'manage' && draft.id && <form className="quick-command-form" onSubmit={(event) => {
      event.preventDefault();
      if (!draft.name.trim() || !draft.group.trim() || !draft.command.trim()) return;
      save({ ...draft, id: draft.id || crypto.randomUUID(), name: draft.name.trim(), group: draft.group.trim(), command: draft.command.trim() }); setDraft(empty);
    }}>
      <input required aria-label={t('指令名称')} placeholder={t('指令名称')} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
      <input required aria-label={t('分组名称')} placeholder={t('分组名称')} value={draft.group} onChange={(event) => setDraft({ ...draft, group: event.target.value })} />
      <select aria-label={t('适用服务器')} value={draft.serverId ?? ''} onChange={(event) => setDraft({ ...draft, serverId: event.target.value || null })}><option value="">{t('全部服务器')}</option>{servers.map((server) => <option key={server.id} value={server.id}>{server.name}</option>)}</select>
      <textarea required aria-label={t('命令和参数')} placeholder={t('命令和参数，可带参数，例如 tail -n 100 /var/log/syslog')} value={draft.command} onChange={(event) => setDraft({ ...draft, command: event.target.value })} />
      <div><button className="primary-button" type="submit" disabled={!draft.name.trim() || !draft.group.trim() || !draft.command.trim()}>{t(draft.id ? '保存' : '添加快捷指令')}</button>{draft.id && <button className="secondary-button" type="button" onClick={() => setDraft(empty)}>{t('取消')}</button>}</div>
    </form>}
  </section>;
  if (!standalone) return <div className="settings-section quick-command-entry"><div><h3>{t('快捷指令')}</h3><p>{t('保存常用命令，连接服务器后可从终端命令栏插入。')}</p></div><button className="secondary-button" onClick={() => void windowApi.openQuickCommands('manage')}>{t('管理快捷指令')}</button></div>;
  return <main className="quick-command-window" data-theme={localStorage.getItem('oneshell-theme') === 'dark' ? 'dark' : 'light'}>{content}</main>;
}
