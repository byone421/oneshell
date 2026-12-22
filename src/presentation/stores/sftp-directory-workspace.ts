import type { DirectoryListing } from '@/domain/entities/sftp';
import type { LocalListing } from '@/domain/entities/upload';
import type { DirectoryWorkspace } from './directory-store';
import { useLocalStore } from './upload-store';
import { useRemoteDirectoryStore } from './remote-directory-store';

interface WorkspaceSnapshot { local?: DirectoryWorkspace<LocalListing>; remote?: DirectoryWorkspace<DirectoryListing> }
export function snapshotSftpWorkspace(sessionId: string): string {
  const snapshot = JSON.stringify({ local: useLocalStore.getState().workspaces[sessionId], remote: useRemoteDirectoryStore.getState().workspaces[sessionId] });
  return snapshot;
}
export function restoreSftpWorkspace(sessionId: string, snapshot: string) {
  let value: WorkspaceSnapshot;
  try { value = JSON.parse(snapshot) as WorkspaceSnapshot; } catch { return; }
  if (value.local) useLocalStore.getState().restore(sessionId, value.local);
  if (value.remote) useRemoteDirectoryStore.getState().restore(sessionId, value.remote);
}
