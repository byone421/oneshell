export interface ConnectionRecord {
  id: string;
  serverId: string;
  serverName: string;
  host: string;
  port: number;
  username: string;
  connectedAt: number;
}

export interface ConnectionHistoryRepository {
  list(): Promise<ConnectionRecord[]>;
  clear(): Promise<void>;
}
