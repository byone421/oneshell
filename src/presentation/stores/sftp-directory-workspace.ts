import type { DirectoryListing } from '@/domain/entities/sftp';
import type { LocalListing } from '@/domain/entities/upload';
import type { DirectoryWorkspace } from './directory-store';
import { useLocalStore } from './upload-store';
import { useRemoteDirectoryStore } from './remote-directory-store';

interface WorkspaceSnapshot { local?: DirectoryWorkspace<LocalListing>; remote?: DirectoryWorkspace<DirectoryListing> }
export function snapshotSftpWorkspace(sessionId: string): string {
  return JSON.stringify({ local: useLocalStore.getState().workspaces[sessionId], remote: useRemoteDirectoryStore.getState().workspaces[sessionId] });
}
export function restoreSftpWorkspace(sessionId: string, snapshot: string) {
  const value: WorkspaceSnapshot = JSON.parse(snapshot);
  if (value.local) useLocalStore.getState().restore(sessionId, value.local);
  if (value.remote) useRemoteDirectoryStore.getState().restore(sessionId, value.remote);
}
