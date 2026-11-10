import { invoke } from '@tauri-apps/api/core';
import type { ServerGroup, ServerGroupInput, ServerGroupRepository } from '@/domain/entities/server';
import { isDesktop } from './ssh-api';

const now = new Date().toISOString();
// Browser preview is explicitly temporary, matching preview server configuration.
let previewGroups: ServerGroup[] = [
  { id: 'production', name: '生产环境', color: '#f59e0b', sortOrder: 0, createdAt: now, updatedAt: now },
  { id: 'personal', name: '个人设备', color: '#3b82f6', sortOrder: 1, createdAt: now, updatedAt: now }
];
function unique(input: ServerGroupInput, id?: string) {
  if (previewGroups.some((group) => group.id !== id && group.name.toLowerCase() === input.name.toLowerCase())) throw new Error('分组名称已存在。');
}
export const groupRepository: ServerGroupRepository = {
  async list() { return isDesktop() ? invoke<ServerGroup[]>('group_list') : [...previewGroups]; },
  async create(input) {
    if (isDesktop()) return invoke<ServerGroup>('group_create', { input });
    unique(input);
    const timestamp = new Date().toISOString();
    const group: ServerGroup = { ...input, id: crypto.randomUUID(), sortOrder: Math.max(-1, ...previewGroups.map((g) => g.sortOrder)) + 1, createdAt: timestamp, updatedAt: timestamp };
    previewGroups = [...previewGroups, group];
    return group;
  },
  async update(id, input) {
    if (isDesktop()) return invoke<ServerGroup>('group_update', { id, input });
    unique(input, id);
    const previous = previewGroups.find((group) => group.id === id);
    if (!previous) throw new Error('分组不存在，请刷新后重试。');
    const group = { ...previous, ...input, updatedAt: new Date().toISOString() };
    previewGroups = previewGroups.map((g) => g.id === id ? group : g);
    return group;
  },
  async remove(id) {
    if (isDesktop()) return invoke<void>('group_delete', { id });
    previewGroups = previewGroups.filter((group) => group.id !== id);
  },
  async reorder(ids) {
    if (isDesktop()) return invoke<ServerGroup[]>('group_reorder', { ids });
    if (ids.length !== previewGroups.length || new Set(ids).size !== ids.length || ids.some((id) => !previewGroups.some((group) => group.id === id))) throw new Error('分组列表已发生变化，请刷新后重试。');
    previewGroups = ids.map((id, sortOrder) => ({ ...previewGroups.find((group) => group.id === id)!, sortOrder }));
    return [...previewGroups];
  }
};
