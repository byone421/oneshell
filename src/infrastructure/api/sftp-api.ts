import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { SftpGateway, Transfer } from '@/domain/entities/sftp';
import { isDesktop } from './ssh-api';

function desktop() { if (!isDesktop()) throw new Error('SFTP 文件管理需要桌面版和已连接的 SSH 会话。'); }
export const sftpGateway: SftpGateway = {
  inspect: (request) => invoke('transfer_inspect', { request }),
  async open(sessionId, browserId) { desktop(); return invoke('sftp_open', { sessionId, browserId }); },
  close: (browserId) => invoke('sftp_close', { browserId }),
  list: (browserId, path) => invoke('sftp_list', { browserId, path }),
  stat: (browserId, path) => invoke('sftp_stat', { browserId, path }),
  editRead: (browserId, path) => invoke('sftp_edit_read', { browserId, path }),
  editSave: (browserId, path, content, expectedFingerprint, overwrite) => invoke('sftp_edit_save', { browserId, path, content, expectedFingerprint, overwrite }),
  externalEditOpen: (browserId, path) => invoke('sftp_edit_external_open', { browserId, path }),
  externalEditSave: (editId, overwrite) => invoke('sftp_edit_external_save', { editId, overwrite }),
  externalEditReload: (editId) => invoke('sftp_edit_external_reload', { editId }),
  externalEditDiscard: (editId) => invoke('sftp_edit_external_discard', { editId }),
  changePermissions: (browserId, path, permissions, recursive) => invoke('sftp_change_permissions', { browserId, path, permissions, recursive }),
  mkdir: (browserId, path) => invoke('sftp_mkdir', { browserId, path }),
  createFile: (browserId, path) => invoke('sftp_create_file', { browserId, path }),
  remove: (browserId, path) => invoke('sftp_remove', { browserId, path, confirmed: true }),
  rename: (browserId, from, to) => invoke('sftp_rename', { browserId, from, to }),
  pickFile: (direction, suggestedName) => invoke('sftp_pick_file', { direction, suggestedName }),
  start: (request) => invoke('transfer_start', { request }),
  cancel: (transferId) => invoke('transfer_cancel', { transferId }),
  async transfers() { desktop(); return invoke('transfer_list'); },
  async subscribe(callback) {
    desktop();
    const stops: (() => void)[] = [];
    try {
      for (const event of ['transfer://progress', 'transfer://completed', 'transfer://failed']) {
        stops.push(await listen<Transfer>(event, ({ payload }) => callback(payload)));
      }
    } catch (error) { stops.forEach((stop) => stop()); throw error; }
    return () => stops.forEach((stop) => stop());
  }
};
