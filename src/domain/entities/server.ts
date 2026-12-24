export type AuthType = 'password' | 'privateKey';

export type ProxyMode = 'direct' | 'jump' | 'command';

export type ForwardKind = 'local' | 'remote' | 'dynamic';

export interface ForwardSpec {
  id: string;
  kind: ForwardKind;
  bindAddress: string;
  bindPort: number;
  destinationHost?: string;
  destinationPort?: number;
  autoStart: boolean;
}

export interface SshAdvancedOptions {
  proxyMode: ProxyMode;
  proxyJumpServerIds: string[];
  proxyCommand?: string;
  forwardAgent: boolean;
  sshConfigAlias?: string;
  forwardingProfiles: ForwardSpec[];
}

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
  sftpLocalPaths?: string[] | null;
  sftpRemotePaths?: string[] | null;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  sshOptions?: SshAdvancedOptions;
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
  privateKeyPath?: string;
  sshOptions?: SshAdvancedOptions;
}

export interface SshConnectionTestInput extends SshConnectionOptions {
  serverId?: string;
  password?: string;
  passphrase?: string;
  useSavedPassword: boolean;
  useSavedPassphrase: boolean;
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
  testConnection(input: SshConnectionTestInput): Promise<boolean>;
  connect(serverId: string, sessionId: string): Promise<SshSession>;
  disconnect(sessionId: string): Promise<void>;
  getStatus(sessionId: string): Promise<SshSession>;
  list(): Promise<SshSession[]>;
  confirmHost(sessionId: string, accept: boolean): Promise<SshSession>;
  serverHostKey(serverId: string): Promise<HostKey | null>;
  forgetHostKey(key: HostKey): Promise<void>;
  subscribe(callback: (session: SshSession) => void): Promise<() => void>;
}

export interface ForwardRuntime extends ForwardSpec {
  sessionId: string;
  status: 'starting' | 'running' | 'stopped' | 'failed';
  error?: string;
}

export interface SshForwardingGateway {
  start(sessionId: string, spec: ForwardSpec): Promise<ForwardRuntime>;
  stop(sessionId: string, forwardId: string): Promise<void>;
  list(sessionId: string): Promise<ForwardRuntime[]>;
}

export interface SshConfigImportResult { servers: Server[]; warnings: string[]; }
