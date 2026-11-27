export interface RemoteFile {
  name: string; path: string; fileType: 'file' | 'directory' | 'symlink' | 'unknown';
  size: number | null; permissions: number | null; modifiedAt: number | null; isDirectory: boolean;
  ownerName?: string | null;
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
export type EditableFile = { kind: 'text'; content: string; fingerprint: string } | { kind: 'tooLarge'; size: number } | { kind: 'binary'; fingerprint: string };
export interface ExternalEditInfo { id: string; fileName: string }
export interface ConflictResolution { action: ConflictAction; applyAll: boolean; newName?: string }
export interface SftpGateway {
  inspect(request: TransferRequest): Promise<TransferInspection>;
  open(sessionId: string, browserId: string): Promise<DirectoryListing>;
  close(browserId: string): Promise<void>;
  list(browserId: string, path: string): Promise<DirectoryListing>;
  stat(browserId: string, path: string): Promise<RemoteFile>;
  editRead(browserId: string, path: string): Promise<EditableFile>;
  editSave(browserId: string, path: string, content: string, expectedFingerprint: string, overwrite: boolean): Promise<string>;
  externalEditOpen(browserId: string, path: string): Promise<ExternalEditInfo>;
  externalEditSave(editId: string, overwrite: boolean): Promise<string>;
  externalEditReload(editId: string): Promise<ExternalEditInfo>;
  externalEditDiscard(editId: string): Promise<void>;
  changePermissions(browserId: string, path: string, permissions: number, recursive: boolean): Promise<void>;
  mkdir(browserId: string, path: string): Promise<void>;
  createFile(browserId: string, path: string): Promise<void>;
  remove(browserId: string, path: string): Promise<void>;
  rename(browserId: string, from: string, to: string): Promise<void>;
  pickFile(direction: Direction, suggestedName: string): Promise<string[]>;
  start(request: TransferRequest): Promise<Transfer>;
  cancel(transferId: string): Promise<void>;
  transfers(): Promise<Transfer[]>;
  subscribe(callback: (transfer: Transfer) => void): Promise<() => void>;
}
