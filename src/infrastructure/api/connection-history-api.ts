import { invoke } from '@tauri-apps/api/core';
import type { ConnectionHistoryRepository, ConnectionRecord } from '@/domain/entities/connection-history';
import { isDesktop } from './ssh-api';

export const connectionHistoryRepository: ConnectionHistoryRepository = {
  async list() { return isDesktop() ? invoke<ConnectionRecord[]>('connection_history_list') : []; },
  async clear() { if (isDesktop()) await invoke<void>('connection_history_clear'); }
};
