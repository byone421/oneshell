import type { AuthType, SshAdvancedOptions } from '@/domain/entities/server';

export interface ServerFormValues {
  name: string;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  groupId: string | null;
  remark: string;
  sftpLocalPaths?: string;
  sftpRemotePaths?: string;
  privateKeyPath?: string;
  password?: string;
  passphrase?: string;
  deletePassword?: boolean;
  deletePassphrase?: boolean;
  sshOptions?: SshAdvancedOptions;
}
