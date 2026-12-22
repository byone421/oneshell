import { invoke } from '@tauri-apps/api/core';
import type { ServiceGateway, ServiceUnit } from '@/domain/entities/service';
import { isDesktop } from './ssh-api';

export const serviceGateway: ServiceGateway = {
  list(sessionId) {
    if (!isDesktop()) return Promise.reject(new Error('systemctl 服务管理需要桌面版。'));
    return invoke<ServiceUnit[]>('services_list', { sessionId });
  },
  act(sessionId, action, service) {
    if (!isDesktop()) return Promise.reject(new Error('systemctl 服务管理需要桌面版。'));
    return invoke('services_act', { sessionId, action, service });
  },
  logs(sessionId, service) {
    if (!isDesktop()) return Promise.reject(new Error('systemctl 服务管理需要桌面版。'));
    return invoke<string>('services_logs', { sessionId, service });
  }
};
