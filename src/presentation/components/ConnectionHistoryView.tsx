import { useEffect } from 'react';
import { History, Trash2 } from 'lucide-react';
import type { Server } from '@/domain/entities/server';
import { useConnectionHistoryStore } from '@/presentation/stores/connection-history-store';
import { isDesktop } from '@/infrastructure/api/ssh-api';
import { useI18n } from '@/presentation/i18n';

export function ConnectionHistoryView({ servers, onConnect }: { servers: Server[]; onConnect: (server: Server) => void }) {
  const { t, language } = useI18n();
  const { records, loading, clearing, error, load, clear } = useConnectionHistoryStore();
  useEffect(() => { void load(); }, [load]);
  return <section className="history-view" aria-label={t('连接历史记录')}>
    <div className="history-heading"><div><h1>{t('历史记录')}</h1><p>{language === 'zh-CN' ? `最近 ${records.length} 条成功连接 · 最多保留 100 条` : `${records.length} recent successful connections · up to 100 kept`}</p></div><button className="secondary-button" disabled={!records.length || loading || clearing} onClick={() => void clear()}><Trash2 size={14} />{t(clearing ? '清除中…' : '一键清除')}</button></div>
    {!isDesktop() && <p className="form-note">{t('仅桌面版记录真实 SSH 连接，浏览器预览不生成连接记录。')}</p>}
    {error && <p className="connection-error" role="alert">{error}<button className="secondary-button" disabled={loading || clearing} onClick={() => void load()}>{t('重试')}</button></p>}
    {!records.length ? <div className="history-empty"><History size={28} /><h2>{t(loading ? '正在加载…' : '暂无连接记录')}</h2><p>{t('成功连接服务器后，记录会显示在这里。')}</p></div> : <div className="history-table-scroll"><table className="history-table"><thead><tr><th>{t('服务器')}</th><th>{t('连接地址')}</th><th>{t('连接时间')}</th><th><span className="history-action-label">{t('操作')}</span></th></tr></thead><tbody>{records.map((record) => {
      const server = servers.find((item) => item.id === record.serverId);
      const date = new Date(record.connectedAt * 1000);
      return <tr key={record.id} onDoubleClick={() => { if (server && !clearing) onConnect(server); }}><td><strong title={record.serverName}>{record.serverName}</strong>{!server && <small>{t('服务器已删除')}</small>}</td><td><span title={`${record.username}@${record.host}:${record.port}`}>{record.username}@{record.host}:{record.port}</span></td><td><time dateTime={date.toISOString()}>{date.toLocaleString(language, { hour12: false })}</time></td><td><button className="secondary-button" disabled={!server || clearing} title={server ? t('使用当前服务器配置连接') : t('服务器配置已删除')} onClick={() => server && onConnect(server)}>{t('连接')}</button></td></tr>;
    })}</tbody></table></div>}
  </section>;
}
