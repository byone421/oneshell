import type { SshGateway } from '@/domain/entities/server';

export async function inspectExit(gateway: Pick<SshGateway, 'list'>) {
  // Read the backend registry so a delayed UI event cannot hide a live connection.
  return (await gateway.list()).filter((session) => session.status !== 'disconnected' && session.status !== 'failed');
}
