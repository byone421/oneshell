export type AuthType = 'password' | 'privateKey';

export interface Server {
  id: string;
  groupId: string | null;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  credentialRef?: string;
  privateKeyPath?: string;
  passphraseRef?: string;
  remark?: string;
  sftpLocalPath?: string | null;
  sftpRemotePath?: string | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ServerGroup {
  id: string;
  name: string;
  color: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ServerGroupInput { name: string; color: string }

export interface ServerGroupRepository {
  list(): Promise<ServerGroup[]>;
  create(input: ServerGroupInput): Promise<ServerGroup>;
  update(id: string, input: ServerGroupInput): Promise<ServerGroup>;
  reorder(ids: string[]): Promise<ServerGroup[]>;
  remove(id: string): Promise<void>;
}

export type SshConnectionStatus = 'disconnected' | 'connecting' | 'verifyingHost' | 'authenticating' | 'connected' | 'failed';

export interface SshConnectionOptions {
  host: string;
  port: number;
  username: string;
  authType: AuthType;
}

export interface SshSession {
  revision: number;
  sessionId: string;
  serverId: string;
  status: SshConnectionStatus;
  connectedAt: number | null;
  lastActivityAt: number;
  hostKey: HostKey | null;
  error: SshError | null;
}

export interface HostKey {
  host: string;
  port: number;
  algorithm: string;
  fingerprint: string;
  publicKey: string;
}

export interface SshError { code: string; category?: string; message?: string }

export interface SshGateway {
  connect(serverId: string, sessionId: string): Promise<SshSession>;
  disconnect(sessionId: string): Promise<void>;
  getStatus(sessionId: string): Promise<SshSession>;
  list(): Promise<SshSession[]>;
  confirmHost(sessionId: string, accept: boolean): Promise<SshSession>;
  serverHostKey(serverId: string): Promise<HostKey | null>;
  forgetHostKey(key: HostKey): Promise<void>;
  subscribe(callback: (session: SshSession) => void): Promise<() => void>;
}
