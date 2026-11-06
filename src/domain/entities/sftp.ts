export interface RemoteFile {
  name: string; path: string; fileType: 'file' | 'directory' | 'symlink' | 'unknown';
  size: number | null; permissions: number | null; modifiedAt: number | null; isDirectory: boolean;
}
export interface DirectoryListing { path: string; files: RemoteFile[] }
export type Direction = 'upload' | 'download';
export interface Transfer {
  transferId: string; sessionId: string; serverId: string; direction: Direction; fileName: string;
  totalBytes: number; transferredBytes: number; progress: number; speed: number;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'; error: string | null; updatedAt: number;
  uploadBatchId?: string | null;
}
export interface TransferRequest {
  sessionId: string; direction: Direction; localPath: string; remotePath: string; overwrite: boolean;
  resume?: boolean;
}
export type ConflictAction = 'overwrite' | 'skip' | 'resume' | 'rename';
export interface TransferInspection { source: RemoteFile; target: RemoteFile | null }
export interface ConflictResolution { action: ConflictAction; applyAll: boolean; newName?: string }
export interface SftpGateway {
  inspect(request: TransferRequest): Promise<TransferInspection>;
  open(sessionId: string, browserId: string): Promise<DirectoryListing>;
  close(browserId: string): Promise<void>;
  list(browserId: string, path: string): Promise<DirectoryListing>;
  stat(browserId: string, path: string): Promise<RemoteFile>;
  mkdir(browserId: string, path: string): Promise<void>;
  remove(browserId: string, path: string): Promise<void>;
  rename(browserId: string, from: string, to: string): Promise<void>;
  pickFile(direction: Direction, suggestedName: string): Promise<string[]>;
  start(request: TransferRequest): Promise<Transfer>;
  cancel(transferId: string): Promise<void>;
  transfers(): Promise<Transfer[]>;
  subscribe(callback: (transfer: Transfer) => void): Promise<() => void>;
}
