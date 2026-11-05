import { create } from 'zustand';
import type { Server, ServerGroup } from '@/domain/entities/server';
import type { ServerFormValues } from '@/application/dto/server-form';
import { createServerService } from '@/application/services/server-service';
import { isDesktop, listServers, saveServer, deleteServer, errorMessage } from '@/infrastructure/api/ssh-api';

const now = new Date().toISOString();
const groups: ServerGroup[] = [
  { id: 'production', name: '生产环境', sortOrder: 0, createdAt: now, updatedAt: now },
  { id: 'personal', name: '个人设备', sortOrder: 1, createdAt: now, updatedAt: now }
];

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
  add: (values: ServerFormValues) => Promise<void>;
  update: (id: string, values: ServerFormValues) => Promise<void>;
  remove: (id: string) => Promise<void>;
  select: (id: string) => void;
}

const service = createServerService();
export const useServerStore = create<ServerState>((set, get) => ({
  servers: isDesktop() ? [] : initialServers,
  groups,
  selectedId: null,
  error: null,
  load: async () => {
    if (!isDesktop()) return;
    try { set({ servers: await listServers(), error: null }); }
    catch (e) { set({ error: errorMessage(e) }); }
  },
  add: async (values) => {
    let server = service.create(values);
    if (isDesktop()) server = await saveServer(server, values);
    set((state) => ({ servers: [...state.servers, server], error: null }));
  },
  update: async (id, values) => {
    const previous = get().servers.find((server) => server.id === id);
    if (!previous) throw new Error('服务器不存在');
    let server = { ...previous, ...service.update(id, values), createdAt: previous.createdAt };
    if (isDesktop()) server = await saveServer(server, values);
    set((state) => ({ servers: state.servers.map((s) => s.id === id ? server : s), error: null }));
  },
  remove: async (id) => {
    try {
      if (isDesktop()) await deleteServer(id);
      set((state) => ({ servers: state.servers.filter((server) => server.id !== id), selectedId: state.selectedId === id ? null : state.selectedId, error: null }));
    } catch (e) { set({ error: errorMessage(e) }); }
  },
  select: (id) => set({ selectedId: id })
}));
