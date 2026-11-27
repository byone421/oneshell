export type UploadStatus = 'scanning' | 'preparing' | 'pending' | 'queued' | 'running' | 'awaitingConfirmation' | 'completed' | 'failed' | 'cancelled' | 'skipped';
export interface LocalEntry { name: string; path: string; kind: 'file' | 'directory' | 'symlink' | 'special'; size: number; modifiedAt?: number | null }
export interface LocalListing { path: string; parent: string | null; files: LocalEntry[] }
export interface UploadRoot {
  id: string; name: string; isDirectory: boolean; status: UploadStatus; totalBytes: number; transferredBytes: number;
  progress: number | null; speed: number; totalFiles: number; completedFiles: number; failedFiles: number;
  skippedFiles: number; cancelledFiles: number; conflicts: number; error: string | null;
}
export interface UploadBatch { id: string; revision: number; changedRootId?: string | null; changedItemId?: string | null; sessionId: string; remoteDirectory: string; roots: UploadRoot[] }
export interface UploadItem {
  id: string; batchId: string; rootId: string; relativePath: string; remotePath: string; totalBytes: number;
  transferredBytes: number; speed: number; status: UploadStatus; error: string | null; transferId: string | null;
  source?: import('./sftp').RemoteFile | null; target?: import('./sftp').RemoteFile | null;
}
export type UploadResolution = import('./sftp').ConflictResolution & { rootId: string; itemId: string };
export interface UploadPage { revision: number; total: number; items: UploadItem[] }
export interface UploadRequest { sessionId: string; remoteDirectory: string; localPaths: string[]; overwrite?: boolean }
export interface UploadGateway {
  resolve(batchId: string, resolution: UploadResolution): Promise<void>;
  localList(path: string | null): Promise<LocalListing>;
  localCreate(parent: string, name: string, isDirectory: boolean): Promise<void>;
  localReadText(path: string): Promise<string>;
  localWriteText(path: string, content: string, expected: string): Promise<void>;
  localRename(path: string, name: string): Promise<void>;
  localRemove(path: string): Promise<void>;
  localOpen(path: string): Promise<void>;
  create(request: UploadRequest): Promise<UploadBatch>;
  list(): Promise<UploadBatch[]>;
  items(batchId: string, rootId: string, offset: number): Promise<UploadPage>;
  decide(batchId: string, rootId: string | null, decision: 'overwrite' | 'skip' | 'cancel'): Promise<void>;
  cancel(batchId: string, rootId?: string, itemId?: string): Promise<void>;
  subscribe(callback: (batch: UploadBatch) => void): Promise<() => void>;
}
