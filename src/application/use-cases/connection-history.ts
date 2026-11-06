import type { ConnectionHistoryRepository } from '@/domain/entities/connection-history';

export function createConnectionHistoryUseCases(repository: ConnectionHistoryRepository) {
  return {
    list: () => repository.list(),
    clear: () => repository.clear()
  };
}
