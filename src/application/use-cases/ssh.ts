import type { SshGateway } from '@/domain/entities/server';

export function createSshUseCases(gateway: SshGateway) {
  return {
    connect: (serverId: string, sessionId: string) => gateway.connect(serverId, sessionId),
    disconnect: (sessionId: string) => gateway.disconnect(sessionId),
    getStatus: (sessionId: string) => gateway.getStatus(sessionId),
    list: () => gateway.list(),
    confirmHost: (sessionId: string, accept: boolean) => gateway.confirmHost(sessionId, accept),
    subscribe: (callback: Parameters<SshGateway['subscribe']>[0]) => gateway.subscribe(callback)
  };
}
