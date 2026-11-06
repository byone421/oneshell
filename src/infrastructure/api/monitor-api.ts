import { Channel, invoke } from '@tauri-apps/api/core';
import type { MonitorGateway, MonitorPacket } from '@/domain/entities/monitor';
import { isDesktop } from './ssh-api';

export const monitorGateway: MonitorGateway = {
  async start(sessionId, monitorId, onPacket) {
    if (!isDesktop()) throw new Error('服务器监控需要桌面版及已连接的 Linux SSH 会话。');
    const output = new Channel<MonitorPacket>();
    output.onmessage = onPacket;
    try { await invoke('monitor_start', { sessionId, monitorId, output }); }
    catch (error) { output.onmessage = () => {}; throw error; }
    return () => { output.onmessage = () => {}; };
  },
  stop: (monitorId) => invoke('monitor_stop', { monitorId })
};
