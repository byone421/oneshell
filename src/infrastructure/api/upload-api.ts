import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { UploadBatch, UploadGateway } from '@/domain/entities/upload';
import { isDesktop } from './ssh-api';

function desktop() { if (!isDesktop()) throw new Error('本地文件与上传需要桌面版。'); }
export const uploadGateway: UploadGateway = {
  resolve: (batchId, resolution) => invoke('upload_resolve', { batchId, resolution }),
  async localList(path) { desktop(); return invoke('local_list', { path }); },
  async localCreate(parent, name, isDirectory) { desktop(); return invoke('local_create', { parent, name, isDirectory }); },
  async localReadText(path) { desktop(); return invoke('local_read_text', { path }); },
  async localWriteText(path, content, expected) { desktop(); return invoke('local_write_text', { path, content, expected }); },
  async localRename(path, name) { desktop(); return invoke('local_rename', { path, name }); },
  async localRemove(path) { desktop(); return invoke('local_remove', { path }); },
  async localOpen(path) { desktop(); return invoke('local_open', { path }); },
  create: (request) => invoke('upload_create', { request }),
  async list() { desktop(); return invoke('upload_list'); },
  items: (batchId, rootId, offset) => invoke('upload_items', { batchId, rootId, offset }),
  decide: (batchId, rootId, decision) => invoke('upload_decide', { batchId, rootId, decision }),
  cancel: (batchId, rootId, itemId) => invoke('upload_cancel', { batchId, rootId: rootId ?? null, itemId: itemId ?? null }),
  async subscribe(callback) {
    desktop();
    return listen<UploadBatch>('upload://snapshot', ({ payload }) => callback(payload));
  }
};
