import type { ForwardSpec, HostKey, SshConnectionTestInput, SshForwardingGateway, SshGateway } from '@/domain/entities/server';

export function createSshUseCases(gateway: SshGateway, forwarding?: SshForwardingGateway) {
  return {
    testConnection: (input: SshConnectionTestInput) => gateway.testConnection(input),
    connect: (serverId: string, sessionId: string) => gateway.connect(serverId, sessionId),
    disconnect: (sessionId: string) => gateway.disconnect(sessionId),
    getStatus: (sessionId: string) => gateway.getStatus(sessionId),
    list: () => gateway.list(),
    confirmHost: (sessionId: string, accept: boolean) => gateway.confirmHost(sessionId, accept),
    serverHostKey: (serverId: string) => gateway.serverHostKey(serverId),
    forgetHostKey: (key: HostKey) => gateway.forgetHostKey(key),
    subscribe: (callback: Parameters<SshGateway['subscribe']>[0]) => gateway.subscribe(callback),
    startForward: (sessionId: string, spec: ForwardSpec) => forwarding?.start(sessionId, spec),
    stopForward: (sessionId: string, forwardId: string) => forwarding?.stop(sessionId, forwardId),
    listForwards: (sessionId: string) => forwarding?.list(sessionId)
  };
}
