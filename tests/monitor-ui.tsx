// Development-only browser fixture. All metrics here are explicitly simulated.
import './sftp-ui';
import { monitorGateway } from '../src/infrastructure/api/monitor-api';
import type { MonitorPacket, ServerMetrics } from '../src/domain/entities/monitor';

const streams: { id: string; sessionId: string; receive: (packet: MonitorPacket) => void; active: boolean; index: number }[] = [];
function sample(sessionId: string, index: number): ServerMetrics {
  const cpu = { name: 'cpu', usagePercent: index ? 36.5 : null, userPercent: index ? 21 : null, systemPercent: index ? 15.5 : null, idlePercent: index ? 63.5 : null, userTicks: 120, systemTicks: 50, idleTicks: 800 };
  return { sessionId, serverId: sessionId === 'session-b' ? 'b' : 'a', collectedAt: 1793937600000 + index * 4000,
    hostname: `linux-${sessionId}`, operatingSystem: 'Ubuntu 24.04 LTS · 测试夹具', cpu, cores: [{ ...cpu, name: 'cpu0' }, { ...cpu, name: 'cpu1' }],
    memory: { totalBytes: 8589934592, usedBytes: 3221225472, availableBytes: 5368709120, usagePercent: 37.5, swapTotalBytes: 2147483648, swapUsedBytes: 0 },
    disks: [{ filesystem: '/dev/sda1', mountPoint: '/', totalBytes: 107374182400, usedBytes: 32212254720, availableBytes: 69793218560, usagePercent: 32 }, { filesystem: 'nfs:/export/data', mountPoint: '/mnt/中文 文件', totalBytes: 214748364800, usedBytes: 107374182400, availableBytes: 107374182400, usagePercent: 50 }],
    network: ['eth0', 'eth1', 'lo'].map((name) => ({ name, receivedBytes: 104857600, sentBytes: 52428800, receiveRate: index ? 524288 : null, sendRate: index ? 131072 : null })),
    uptime: 172800 + index * 4, loadAverage: [0.25, 0.41, 0.35] };
}
function publish(stream: typeof streams[number]) { stream.receive({ monitorId: stream.id, sessionId: stream.sessionId, metrics: sample(stream.sessionId, stream.index++), stopped: false, error: null }); }
Object.assign(monitorGateway, {
  async start(sessionId: string, id: string, receive: (packet: MonitorPacket) => void) {
    const stream = { id, sessionId, receive, active: true, index: 0 };
    streams.push(stream); publish(stream);
    return () => {};
  },
  async stop(id: string) { const stream = streams.find((s) => s.id === id); if (stream) stream.active = false; }
});
const controls = document.createElement('div');
controls.style.cssText = 'position:fixed;bottom:0;left:6px;z-index:10;display:flex;gap:8px;background:#fff;color:#333;font:11px sans-serif;padding:4px;border:1px solid #bbb';
controls.append('测试夹具 · 模拟指标');
for (const [label, action] of [
  ['下一次采样', () => streams.filter((s) => s.active).forEach(publish)],
  ['迟到旧数据', () => streams.filter((s) => !s.active).forEach(publish)],
  ['模拟断线', () => window.sftpFixture.disconnect(streams.at(-1)?.sessionId ?? 'session-a')],
  ['模拟错误', () => { const stream = streams.at(-1); if (stream) stream.receive({ monitorId: stream.id, sessionId: stream.sessionId, metrics: null, stopped: true, error: '监控采集失败（测试夹具）' }); }]
] as const) {
  const button = document.createElement('button'); button.textContent = label; button.onclick = action; controls.append(button);
}
document.body.append(controls);
