import { useEffect } from 'react';
import { ArrowRight, FolderTree, History, Plus, Search, Server as ServerIcon, Settings, ShieldCheck, Terminal } from 'lucide-react';
import type { Server } from '@/domain/entities/server';
import { useServerStore } from '@/presentation/stores/server-store';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { useConnectionHistoryStore } from '@/presentation/stores/connection-history-store';
import { isDesktop } from '@/infrastructure/api/ssh-api';
import { useI18n } from '@/presentation/i18n';

interface HomeViewProps {
  onCreate: () => void;
  onConnect: (server: Server) => void;
  onSelect: (id: string) => void;
  onSearch: () => void;
  onHistory: () => void;
  onSettings: () => void;
}

export function HomeView({ onCreate, onConnect, onSelect, onSearch, onHistory, onSettings }: HomeViewProps) {
  const { t, language } = useI18n();
  const { servers, groups, error: serverError } = useServerStore();
  const { sessions, ready } = useSshStore();
  const { records, loading, clearing, error, load } = useConnectionHistoryStore();
  useEffect(() => { void load(); }, [load]);
  const connectedIds = new Set(Object.values(sessions).filter((session) => session.status === 'connected').map((session) => session.serverId));
  const connectedCount = servers.filter((server) => connectedIds.has(server.id)).length;
  const seen = new Set<string>();
  const recent = [...records].sort((a, b) => b.connectedAt - a.connectedAt).flatMap((record) => {
    const server = servers.find((item) => item.id === record.serverId);
    if (!server || seen.has(server.id)) return [];
    seen.add(server.id);
    return [{ server, connectedAt: record.connectedAt }];
  }).slice(0, 5);
  const canConnect = !isDesktop() || ready;

  return <section className="home-view" aria-label={t('服务器概览')}>
    <div className="home-content">
      <header className="home-heading"><div><h1>{t('工作区概览')}</h1><p>{t('管理你的服务器，继续上次的工作。')}</p></div><button className="primary-button" onClick={onCreate}><Plus size={14} />{t('添加服务器')}</button></header>
      {!isDesktop() && <p className="home-preview-note">{t('浏览器预览 · 服务器为示例配置，SSH 连接与历史记录需在桌面版使用。')}</p>}
      {serverError && <p className="connection-error" role="alert">{t('服务器配置加载失败：')}{t(serverError)}</p>}

      <dl className="home-stats">
        <div className="home-stat"><dt><ServerIcon size={15} />{t('服务器总数')}</dt><dd>{servers.length}</dd><small>{t('已添加的服务器配置')}</small></div>
        <div className="home-stat"><dt><ShieldCheck size={15} />{t('已连接')}</dt><dd>{connectedCount}</dd><small><span className={`status-dot ${connectedCount ? 'connected' : ''}`} />{t('当前保持 SSH 连接的服务器')}</small></div>
        <div className="home-stat"><dt><FolderTree size={15} />{t('服务器分组')}</dt><dd>{groups.length}</dd><small>{t('按环境或用途整理服务器')}</small></div>
      </dl>

      <div className="home-main-grid">
        <section className="home-panel" aria-labelledby="home-recent-title">
          <div className="home-panel-heading"><h2 id="home-recent-title">{t('最近连接')}</h2><button className="home-text-button" onClick={onHistory}>{t('全部记录')}<ArrowRight size={13} /></button></div>
          {error && <div className="home-history-error" role="alert"><span>{t('连接记录加载失败：')}{t(error)}</span><button className="home-text-button" disabled={loading || clearing} onClick={() => void load()}>{t('重试')}</button></div>}
          {recent.length ? <ul className="home-recent-list">{recent.map(({ server, connectedAt }) => {
            const date = new Date(connectedAt * 1000);
            const connected = connectedIds.has(server.id);
            return <li key={server.id}><button className="home-recent-server" disabled={!canConnect || clearing} onClick={() => onConnect(server)} title={`${t(connected ? '回到终端' : '连接')} ${server.name}`}>
              <span className="home-server-icon"><Terminal size={17} /></span><span className="home-server-copy"><strong>{server.name}</strong><small>{server.username}@{server.host}:{server.port}</small></span>
              <span className="home-recent-meta"><span><span className={`status-dot ${connected ? 'connected' : ''}`} />{t(connected ? '已连接' : '未连接')}</span><time dateTime={date.toISOString()} title={date.toLocaleString(language, { hour12: false })}>{date.toLocaleString(language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}</time></span><ArrowRight className="home-row-arrow" size={15} />
            </button></li>;
          })}</ul> : <div className="home-empty"><History size={24} /><h3>{t(loading ? '正在加载连接记录…' : '暂无最近连接')}</h3><p>{t(error ? '请重试加载连接记录。' : '成功连接服务器后，会在这里显示，方便下次快速访问。')}</p></div>}
        </section>

        <section className="home-panel" aria-labelledby="home-actions-title">
          <div className="home-panel-heading"><h2 id="home-actions-title">{t('常用操作')}</h2></div>
          <div className="home-actions">
            <button onClick={onCreate}><Plus size={16} /><span>{t('添加服务器')}</span><ArrowRight size={13} /></button>
            <button onClick={onSearch}><Search size={16} /><span>{t('搜索服务器')}</span><ArrowRight size={13} /></button>
            <button onClick={onHistory}><History size={16} /><span>{t('连接历史')}</span><ArrowRight size={13} /></button>
            <button onClick={onSettings}><Settings size={16} /><span>{t('工作区设置')}</span><ArrowRight size={13} /></button>
          </div>
          <p className="home-tip">{t('连接服务器后，可在终端右上角打开文件管理和实时监控。')}</p>
        </section>
      </div>

      <section className="home-panel" aria-labelledby="home-servers-title">
        <div className="home-panel-heading"><h2 id="home-servers-title">{t('我的服务器')}<span className="home-count">{servers.length}</span></h2>{servers.length > 6 && <button className="home-text-button" onClick={onSearch}>{t('查看全部')}<ArrowRight size={13} /></button>}</div>
        {servers.length ? <ul className="home-server-grid">{servers.slice(0, 6).map((server) => <li key={server.id}>
          <button className="home-server-details" onClick={() => onSelect(server.id)}><span className={`status-dot ${connectedIds.has(server.id) ? 'connected' : ''}`} /><span className="home-server-copy"><strong>{server.name}</strong><small>{server.username}@{server.host}:{server.port}</small><span className="home-group-name">{groups.find((group) => group.id === server.groupId)?.name ?? '未分组'}</span></span></button>
          <button className="icon-button" aria-label={`${t('连接')} ${server.name}`} title={`${t('连接')} ${server.name}`} disabled={!canConnect} onClick={() => onConnect(server)}><ArrowRight size={16} /></button>
        </li>)}</ul> : <div className="home-empty"><ServerIcon size={24} /><h3>{t('添加第一台服务器')}</h3><p>{t('保存服务器地址和认证方式，即可开始使用 SSH、文件管理和监控。')}</p><button className="secondary-button" onClick={onCreate}><Plus size={14} />{t('添加服务器')}</button></div>}
      </section>
    </div>
  </section>;
}
