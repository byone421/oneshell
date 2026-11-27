import { useEffect, useState } from 'react';
import { Activity, ExternalLink, Pause, Play, X } from 'lucide-react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { ServerMetrics } from '@/domain/entities/monitor';
import { appendMetrics, createMonitorUseCases } from '@/application/use-cases/monitor';
import { monitorGateway } from '@/infrastructure/api/monitor-api';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { useI18n } from '@/presentation/i18n';

const monitor = createMonitorUseCases(monitorGateway);
const percent = (value: number | null) => value === null ? '—' : `${value.toFixed(1)}%`;
function bytes(value: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const index = Math.min(Math.floor(Math.log2(Math.max(value, 1)) / 10), units.length - 1);
  return `${(value / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}
function uptime(seconds: number, language: string) {
  const days = Math.floor(seconds / 86400), hours = Math.floor(seconds % 86400 / 3600), minutes = Math.floor(seconds % 3600 / 60);
  return language === 'zh-CN' ? `${days ? `${days} 天 ` : ''}${hours} 时 ${minutes} 分` : `${days ? `${days}d ` : ''}${hours}h ${minutes}m`;
}
const time = (value: number) => new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function MonitorPanel({ sessionId, serverName, onClose, onDetach }: { sessionId: string | null; serverName?: string; onClose: () => void; onDetach?: () => Promise<void> }) {
  const { t, language } = useI18n();
  const connected = useSshStore((s) => sessionId !== null && s.sessions[sessionId]?.status === 'connected');
  const [history, setHistory] = useState<ServerMetrics[]>([]);
  const [status, setStatus] = useState('等待采集');
  const [error, setError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [detachError, setDetachError] = useState<string | null>(null);
  const detach = async () => {
    if (!onDetach) return;
    setDetachError(null);
    try { await onDetach(); } catch (reason) { setDetachError(errorMessage(reason)); }
  };
  useEffect(() => {
    if (!sessionId || !connected) { setHistory([]); setStatus('未连接'); setError(null); return; }
    if (paused) { setStatus('已停止'); return; }
    setHistory([]); setError(null); setStatus('正在采集');
    let disposed = false;
    const stop = monitor.watch(sessionId, (packet) => {
      const next = packet.metrics;
      if (next) { setHistory((current) => appendMetrics(current, next)); setStatus('采集中'); }
      if (packet.stopped) { setStatus('已停止'); setError(packet.error); }
    }, (e) => { if (!disposed) { setStatus('已停止'); setError(errorMessage(e)); } });
    return () => { disposed = true; stop(); };
  }, [sessionId, connected, paused, attempt]);
  const metrics = connected ? history.at(-1) : undefined;
  const stale = paused || status === '已停止';
  const chart = history.map((point) => ({ time: point.collectedAt, cpu: point.cpu.usagePercent, memory: point.memory.usagePercent }));
  return <aside className={`monitor-panel${onDetach ? '' : ' is-standalone'}`} aria-label={t('服务器监控')}>
    <div className="panel-heading"><span className="panel-title" title={serverName}><Activity size={14} /><span>{t('监控')}{serverName ? ` · ${serverName}` : ''}</span></span><div className="monitor-actions">{connected && <button className="icon-button" title={t(paused || status === '已停止' ? '开始监控' : '停止监控')} aria-label={t(paused || status === '已停止' ? '开始监控' : '停止监控')} onClick={() => { if (paused || status === '已停止') { setPaused(false); setAttempt((n) => n + 1); } else setPaused(true); }}>{paused || status === '已停止' ? <Play size={14} /> : <Pause size={14} />}</button>}{onDetach && <button className="icon-button" aria-label={t('在新窗口打开监控')} title={t('在新窗口打开监控')} disabled={!sessionId} onClick={() => void detach()}><ExternalLink size={15} /></button>}<button className="icon-button" aria-label={t(onDetach ? '关闭监控面板' : '关闭窗口')} title={t(onDetach ? '关闭监控面板' : '关闭窗口')} onClick={onClose}><X size={15} /></button></div></div>
    <div className="monitor-content">
      <div className="monitor-server"><strong>{serverName ?? t('未选择终端')}</strong><span>{connected ? `${t(status)} · ${t(stale ? '保留最后采样' : '每 4 秒')} · ${t('最近 5 分钟')}` : t('未连接')}</span>{sessionId && <small title={sessionId}>SSH {sessionId.slice(0, 8)}</small>}</div>
      {detachError && <p className="connection-error" role="alert">{t(detachError)}</p>}
      {error && <p className="connection-error" role="alert">{error}</p>}
      {!metrics ? <div className="monitor-empty"><Activity size={24} /><p>{t(!connected ? '连接 Linux 服务器并选择终端后查看指标。' : paused ? '监控已停止。' : error ? '采集未完成，可点击开始监控重试。' : '正在等待远程服务器的首次采样…')}</p><span>{t('尚无真实监控数据')}</span></div> : <>
        <div className="monitor-system"><strong>{metrics.hostname}</strong><span>{metrics.operatingSystem}</span><span>{t('运行')} {uptime(metrics.uptime, language)} · {time(metrics.collectedAt)} {t('更新')}</span></div>
        <section className="monitor-section" aria-label={t('CPU 与内存')}>
          <div className="monitor-summary"><div><span>CPU</span><strong>{percent(metrics.cpu.usagePercent)}</strong></div><div><span>{t('内存')}</span><strong>{percent(metrics.memory.usagePercent)}</strong></div></div>
          {metrics.cpu.usagePercent === null && <p className="monitor-note">{t('CPU 与网络速率需要相邻两次有效采样。')}</p>}
          <div className="monitor-chart" role="img" aria-label={t('最近五分钟 CPU 和内存使用率趋势')}>
            <ResponsiveContainer width="100%" height={135} minWidth={0} initialDimension={{ width: 1, height: 135 }}>
              <LineChart data={chart} margin={{ top: 8, right: 6, left: -25, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--border-subtle)" />
                <XAxis dataKey="time" tickFormatter={time} minTickGap={48} tick={{ fontSize: 10, fill: 'var(--text-muted)' }} axisLine={false} tickLine={false} />
                <YAxis domain={[0, 100]} ticks={[0, 50, 100]} tick={{ fontSize: 10, fill: 'var(--text-muted)' }} axisLine={false} tickLine={false} />
                <Tooltip labelFormatter={(value) => time(Number(value))} formatter={(value) => typeof value === 'number' ? `${value.toFixed(1)}%` : '—'} contentStyle={{ background: 'var(--panel-background)', borderColor: 'var(--border-subtle)', fontSize: 11 }} />
                <Line name="CPU" dataKey="cpu" stroke="#678b88" strokeWidth={1.8} dot={false} isAnimationActive={false} />
                <Line name={t('内存')} dataKey="memory" stroke="#9790ae" strokeWidth={1.8} dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <dl className="monitor-values"><div><dt>{t('用户态 / 系统态 / 空闲')}</dt><dd>{percent(metrics.cpu.userPercent)} / {percent(metrics.cpu.systemPercent)} / {percent(metrics.cpu.idlePercent)}</dd></div><div><dt>{t('内存 已用 / 总量')}</dt><dd>{bytes(metrics.memory.usedBytes)} / {bytes(metrics.memory.totalBytes)}</dd></div><div><dt>{t('可用内存')}</dt><dd>{bytes(metrics.memory.availableBytes)}</dd></div><div><dt>{t('Swap 已用 / 总量')}</dt><dd>{bytes(metrics.memory.swapUsedBytes)} / {bytes(metrics.memory.swapTotalBytes)}</dd></div><div><dt>{t('负载 1 / 5 / 15 分钟')}</dt><dd>{metrics.loadAverage.map((n) => n.toFixed(2)).join(' / ')}</dd></div></dl>
          <details className="monitor-cores"><summary>{metrics.cores.length}{t('个逻辑 CPU')}</summary><div>{metrics.cores.map((core) => <span key={core.name}>{core.name} <strong>{percent(core.usagePercent)}</strong></span>)}</div></details>
        </section>
        <section className="monitor-section"><h3>{t('磁盘')}</h3><table className="monitor-disks" aria-label={t('磁盘使用情况')}><thead><tr><th scope="col">{t('路径')}</th><th scope="col">{t('可用 / 总大小')}</th></tr></thead><tbody>{metrics.disks.map((disk) => <tr key={`${disk.filesystem}:${disk.mountPoint}`} title={`${disk.mountPoint}\n${disk.filesystem}\n${t('已用')} ${bytes(disk.usedBytes)} · ${t('使用率')} ${percent(disk.usagePercent)}`}><th scope="row"><span>{disk.mountPoint}</span></th><td><div className="monitor-disk-capacity"><progress aria-label={`${disk.mountPoint} ${t('磁盘使用率')}`} value={disk.usagePercent} max={100} /><span>{bytes(disk.availableBytes)} / {bytes(disk.totalBytes)}</span></div></td></tr>)}</tbody></table></section>
        <section className="monitor-section"><h3>{t('网络')} <small>{t('接收 ↓ / 发送 ↑')}</small></h3>{metrics.network.map((net) => <div className="monitor-network" key={net.name}><strong>{net.name}</strong><div><span>↓ {net.receiveRate === null ? '—' : `${bytes(net.receiveRate)}/s`}</span><span>↑ {net.sendRate === null ? '—' : `${bytes(net.sendRate)}/s`}</span></div><small>{t('累计 ↓')} {bytes(net.receivedBytes)} / ↑ {bytes(net.sentBytes)}</small></div>)}</section>
      </>}
    </div>
  </aside>;
}
