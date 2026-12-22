import { create } from 'zustand';
import type { Server, ServerGroup, ServerGroupInput } from '@/domain/entities/server';
import type { ServerFormValues } from '@/application/dto/server-form';
import { createServerService } from '@/application/services/server-service';
import { createGroupUseCases } from '@/application/use-cases/server-groups';
import { groupRepository } from '@/infrastructure/api/group-api';
import { isDesktop, listServers, saveServer, deleteServer, reorderServers, errorMessage } from '@/infrastructure/api/ssh-api';

const now = new Date().toISOString();

const initialServers: Server[] = [
  { id: 'demo-prod', groupId: 'production', name: 'API 网关', host: 'api.example.com', port: 22, username: 'deploy', authType: 'privateKey', remark: '演示服务器', sortOrder: 0, createdAt: now, updatedAt: now },
  { id: 'demo-db', groupId: 'production', name: '分析数据库', host: 'db.example.com', port: 22, username: 'ops', authType: 'password', remark: '演示服务器', sortOrder: 1, createdAt: now, updatedAt: now },
  { id: 'demo-home', groupId: 'personal', name: '家庭实验室', host: '192.168.1.20', port: 2222, username: 'alex', authType: 'password', remark: '演示服务器', sortOrder: 0, createdAt: now, updatedAt: now }
];

interface ServerState {
  servers: Server[];
  groups: ServerGroup[];
  selectedId: string | null;
  error: string | null;
  load: () => Promise<void>;
  addGroup: (input: ServerGroupInput) => Promise<ServerGroup>;
  updateGroup: (id: string, input: ServerGroupInput) => Promise<void>;
  removeGroup: (id: string) => Promise<void>;
  reorderGroups: (ids: string[]) => Promise<void>;
  add: (values: ServerFormValues) => Promise<void>;
  update: (id: string, values: ServerFormValues) => Promise<void>;
  remove: (id: string) => Promise<void>;
  reorder: (ids: string[]) => Promise<void>;
  select: (id: string | null) => void;
}

const service = createServerService();
const groupUseCases = createGroupUseCases(groupRepository);
export const useServerStore = create<ServerState>((set, get) => ({
  servers: isDesktop() ? [] : initialServers,
  groups: [],
  selectedId: null,
  error: null,
  load: async () => {
    try {
      const [servers, groups] = await Promise.all([isDesktop() ? listServers() : Promise.resolve(get().servers), groupUseCases.list()]);
      set({ servers, groups, error: null });
    }
    catch (e) { set({ error: errorMessage(e) }); }
  },
  addGroup: async (input) => {
    const group = await groupUseCases.create(input);
    set((state) => ({ groups: [...state.groups, group] }));
    return group;
  },
  updateGroup: async (id, input) => {
    const group = await groupUseCases.update(id, input);
    set((state) => ({ groups: state.groups.map((g) => g.id === id ? group : g) }));
  },
  removeGroup: async (id) => {
    await groupUseCases.remove(id);
    set((state) => ({ groups: state.groups.filter((g) => g.id !== id), servers: state.servers.map((server) => server.groupId === id ? { ...server, groupId: null, updatedAt: new Date().toISOString() } : server) }));
  },
  reorderGroups: async (ids) => { set({ groups: await groupUseCases.reorder(ids) }); },
  add: async (values) => {
    let server = service.create(values);
    const groupServers = get().servers.filter((item) => item.groupId === server.groupId);
    server = { ...server, sortOrder: Math.max(-1, ...groupServers.map((item) => item.sortOrder)) + 1 };
    if (isDesktop()) server = await saveServer(server, values);
    set((state) => ({ servers: [...state.servers, server], error: null }));
  },
  update: async (id, values) => {
    const previous = get().servers.find((server) => server.id === id);
    if (!previous) throw new Error('服务器不存在');
    const changedGroup = previous.groupId !== values.groupId;
    const nextGroupServers = get().servers.filter((item) => item.id !== id && item.groupId === values.groupId);
    let server = {
      ...previous,
      ...service.update(id, values),
      sortOrder: changedGroup ? Math.max(-1, ...nextGroupServers.map((item) => item.sortOrder)) + 1 : previous.sortOrder,
      createdAt: previous.createdAt
    };
    if (isDesktop()) server = await saveServer(server, values);
    set((state) => ({ servers: state.servers.map((s) => s.id === id ? server : s), error: null }));
  },
  remove: async (id) => {
    try {
      if (isDesktop()) await deleteServer(id);
      set((state) => ({ servers: state.servers.filter((server) => server.id !== id), selectedId: state.selectedId === id ? null : state.selectedId, error: null }));
    } catch (e) { set({ error: errorMessage(e) }); }
  },
  reorder: async (ids) => {
    if (isDesktop()) {
      set({ servers: await reorderServers(ids), error: null });
      return;
    }
    set((state) => {
      const order = new Map(ids.map((id, index) => [id, index]));
      return { servers: state.servers.map((server) => order.has(server.id) ? { ...server, sortOrder: order.get(server.id)! } : server), error: null };
    });
  },
  select: (id) => set({ selectedId: id })
}));
