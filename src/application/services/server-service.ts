import type { Server } from '@/domain/entities/server';
import type { ServerFormValues } from '@/application/dto/server-form';

export interface ServerService {
  create(values: ServerFormValues): Server;
  update(id: string, values: ServerFormValues): Server;
}

export function createServerService(): ServerService {
  const now = () => new Date().toISOString();
  const parsePaths = (value?: string) => [...new Set((value ?? '').split(/\r?\n/u).map((path) => path.trim()).filter(Boolean))];
  const defaultSshOptions = () => ({
    proxyMode: 'direct' as const,
    proxyJumpServerIds: [],
    forwardAgent: false,
    forwardingProfiles: []
  });
  const makeServer = (values: ServerFormValues, id: string): Server => ({
    name: values.name, host: values.host, port: values.port, username: values.username,
    authType: values.authType, privateKeyPath: values.privateKeyPath,
    groupId: values.groupId, remark: values.remark,
    sftpLocalPaths: parsePaths(values.sftpLocalPaths), sftpRemotePaths: parsePaths(values.sftpRemotePaths),
    sshOptions: values.sshOptions ?? defaultSshOptions(),
    id,
    sortOrder: 0,
    createdAt: now(),
    updatedAt: now()
  });
  return {
    create: (values) => makeServer(values, crypto.randomUUID()),
    update: (id, values) => makeServer(values, id)
  };
}
