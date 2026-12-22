import { useCallback, useEffect, useState } from 'react';
import { Activity, ExternalLink, FileText, Play, RefreshCw, RotateCw, Search, Square, X } from 'lucide-react';
import type { ServiceAction, ServiceUnit } from '@/domain/entities/service';
import { serviceGateway } from '@/infrastructure/api/service-api';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { useI18n } from '@/presentation/i18n';

const actions = { start: '启动', stop: '停止', restart: '重启' } as const;
const actionIcons = { start: Play, stop: Square, restart: RotateCw };
const states: Record<string, string> = {
  active: '运行中', inactive: '未运行', failed: '失败', activating: '启动中',
  deactivating: '停止中', reloading: '重新加载中', unloaded: '未加载'
};
const serviceNameOrder = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const filters = { all: '全部', active: '运行中', inactive: '未运行', failed: '失败' } as const;

function ServiceLogs({ sessionId, service, onClose }: { sessionId: string; service: string; onClose: () => void }) {
  const { t } = useI18n();
  const [logs, setLogs] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let current = true;
    setLoading(true); setError(null);
    serviceGateway.logs(sessionId, service).then((result) => {
      if (current) setLogs(result);
    }).catch((reason: unknown) => {
      if (current) setError(errorMessage(reason));
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [sessionId, service, revision]);

  return <div className="service-confirm-backdrop"><section className="service-logs" role="dialog" aria-modal="true" aria-labelledby="service-logs-title">
    <header><div><h2 id="service-logs-title">{t('服务日志')}</h2><small>{service} · {t('最近 500 条')}</small></div>
      <button className="icon-button" aria-label={t('刷新日志')} title={t('刷新日志')} disabled={loading} onClick={() => setRevision((value) => value + 1)}><RefreshCw size={15} className={loading ? 'service-refreshing' : ''} /></button>
      <button className="icon-button" aria-label={t('关闭弹窗')} onClick={onClose}><X size={16} /></button>
    </header>
    {error ? <p className="connection-error" role="alert">{t(error)}</p> : loading ? <p role="status">{t('正在读取服务日志…')}</p> : <div className="service-log-content">{(logs.trim() || t('暂无日志。')).split('\n').map((line, index) => <div className="service-log-line" key={index}><span aria-hidden="true">{index + 1}</span><span>{line || '\u00a0'}</span></div>)}</div>}
  </section></div>;
}

export function ServicePanel({ sessionId, serverName, onClose, onDetach }: {
  sessionId: string | null; serverName?: string; onClose: () => void; onDetach?: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [services, setServices] = useState<ServiceUnit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [logService, setLogService] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ service: ServiceUnit; action: ServiceAction } | null>(null);
  const [completed, setCompleted] = useState<{ action: ServiceAction; service: string } | null>(null);
  const visible = services.filter((service) => {
    const matchesStatus = filter === 'all' || service.active === filter || (filter === 'inactive' && service.active === 'unloaded');
    return matchesStatus && `${service.name} ${service.description}`.toLowerCase().includes(query.trim().toLowerCase());
  });

  const refresh = useCallback(async () => {
    if (!sessionId) return;
    setLoading(true); setError(null);
    try {
      const units = await serviceGateway.list(sessionId);
      setServices([...units].sort((left, right) => serviceNameOrder.compare(left.name, right.name)));
    }
    catch (reason) { setError(errorMessage(reason)); }
    finally { setLoading(false); }
  }, [sessionId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const runConfirmed = async () => {
    if (!sessionId || !confirming) return;
    const { service, action } = confirming;
    setConfirming(null); setPending(service.name); setError(null); setCompleted(null);
    try {
      await serviceGateway.act(sessionId, action, service.name);
      setCompleted({ action, service: service.name });
      await refresh();
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setPending(null); }
  };

  const detach = async () => {
    if (!onDetach) return;
    setError(null);
    try { await onDetach(); }
    catch (reason) { setError(errorMessage(reason)); }
  };

  return <aside className={`monitor-panel service-panel${onDetach ? ' is-docked' : ' is-standalone'}`} aria-label={t('systemctl 服务管理')}>
    <div className="service-heading">
      <span className="service-heading-icon"><Activity size={16} /></span>
      <span className="service-heading-copy"><strong>{t('systemctl 服务管理')}</strong><small>{serverName ?? t('Linux systemd 服务')}</small></span>
      <span className="service-heading-spacer" />
      <button className="icon-button" aria-label={t('刷新服务列表')} title={t('刷新服务列表')} disabled={loading || Boolean(pending) || !sessionId} onClick={() => { setCompleted(null); void refresh(); }}><RefreshCw size={15} className={loading ? 'service-refreshing' : ''} /></button>
      {onDetach && <button className="icon-button" aria-label={t('在新窗口打开服务')} title={t('在新窗口打开服务')} disabled={!sessionId || Boolean(pending)} onClick={() => void detach()}><ExternalLink size={15} /></button>}
      <button className="icon-button" aria-label={t(onDetach ? '关闭服务面板' : '关闭窗口')} title={t(onDetach ? '关闭服务面板' : '关闭窗口')} onClick={onClose}><X size={16} /></button>
    </div>
    <div className="service-content">
      <div className="service-toolbar">
        <label className="service-search"><Search size={15} /><input type="search" aria-label={t('搜索服务')} placeholder={t('搜索服务名称或描述')} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <span className="service-count">{services.length ? t('{count} 项服务').replace('{count}', String(services.length)) : ''}</span>
      </div>
      <div className="service-filters" role="group" aria-label={t('服务状态筛选')}>
        {(Object.keys(filters) as Array<keyof typeof filters>).map((status) => <button key={status} type="button" aria-pressed={filter === status} onClick={() => setFilter(status)}>{t(filters[status])}</button>)}
      </div>
      {error && <p className="connection-error service-feedback" role="alert">{t(error)}</p>}
      {pending && <p className="service-feedback" role="status">{t('正在操作 {service}…', { service: pending })}</p>}
      {!pending && completed && <p className="service-feedback" role="status">{t('已完成 {service} 的“{action}”操作。', { service: completed.service, action: t(actions[completed.action]) })}</p>}
      {loading && !services.length && <div className="service-empty-state"><span className="service-window-spinner" /><strong>{t('正在读取服务列表…')}</strong></div>}
      {visible.length > 0 && <ul className="service-list">{visible.map((service) => <li className="service-row" key={service.name}>
        <span className="service-row-icon"><Activity size={15} /></span>
        <div className="service-row-main"><strong title={service.name}>{service.name}</strong><small title={service.description || service.load}>{service.description || t(states[service.load] ?? service.load)}</small></div>
        <span className={`service-state${service.active === 'active' ? ' is-active' : service.active === 'failed' ? ' is-failed' : ''}`} title={`${service.load} / ${service.active} / ${service.sub}`}><i />{t(states[service.active] ?? states[service.load] ?? service.active)}</span>
        <div className="service-row-actions">{(['start', 'stop', 'restart'] as const).map((action) => {
          const Icon = actionIcons[action];
          return <button key={action} className={`service-action${action === 'stop' ? ' is-stop' : ''}`} disabled={loading || pending !== null || (action === 'start' && service.active === 'active') || (action === 'stop' && service.active !== 'active')} aria-label={`${t(actions[action])} ${service.name}`} onClick={() => setConfirming({ service, action })}><Icon size={12} aria-hidden="true" />{t(actions[action])}</button>;
        })}<button className="service-action" disabled={!sessionId} aria-label={`${t('服务日志')} ${service.name}`} onClick={() => setLogService(service.name)}><FileText size={12} aria-hidden="true" />{t('日志')}</button></div>
      </li>)}</ul>}
      {!visible.length && !loading && !error && <div className="service-empty-state"><span className="service-empty-icon"><Activity size={20} /></span><strong>{t(services.length ? '没有匹配的服务。' : '没有找到 systemd 服务。')}</strong><small>{t(services.length ? '调整筛选条件或关键词试试。' : '刷新列表或确认服务器运行着 systemd。')}</small></div>}
      <p className="service-permission-note">{t('服务操作使用当前 SSH 用户权限。')}</p>
    </div>
    {sessionId && logService && <ServiceLogs key={`${sessionId}:${logService}`} sessionId={sessionId} service={logService} onClose={() => setLogService(null)} />}
    {confirming && <div className="service-confirm-backdrop"><section className="service-confirm" role="alertdialog" aria-modal="true" aria-labelledby="service-confirm-title">
      <span className="service-confirm-icon"><Activity size={19} /></span><h2 id="service-confirm-title">{t('确认服务操作')}</h2>
      <p>{t('确认在 {server} 对服务 {service} 执行“{action}”？', { server: serverName ?? 'SSH', service: confirming.service.name, action: t(actions[confirming.action]) })}</p>
      <div><button className="secondary-button" onClick={() => setConfirming(null)}>{t('取消')}</button><button className={confirming.action === 'stop' ? 'danger-button' : 'primary-button'} onClick={() => void runConfirmed()}>{t(actions[confirming.action])}</button></div>
    </section></div>}
  </aside>;
}
