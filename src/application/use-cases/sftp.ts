import type { DirectoryListing, RemoteFile, SftpGateway, Transfer, TransferRequest } from '@/domain/entities/sftp';

export function childPath(parent: string, name: string) {
  if (!name || name === '.' || name === '..' || /[/\\\x00-\x1f\x7f]/u.test(name)) throw new Error('文件名不能包含路径分隔符或控制字符。');
  return `${parent.replace(/\/+$/u, '')}/${name}`;
}
export function parentPath(path: string) { return path.replace(/\/+$/u, '').replace(/\/[^/]*$/u, '') || '/'; }
export function downloadRequests(sessionId: string, directory: string, files: RemoteFile[], overwrite: boolean): TransferRequest[] {
  if (!directory || !files.length || files.some((file) => file.fileType !== 'file')) throw new Error('请选择普通文件及本地目标目录。');
  return files.map((file) => {
    childPath('/', file.name);
    if (/[<>:"|?*]/u.test(file.name) || /[. ]$/u.test(file.name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(file.name)) throw new Error(`文件名无法安全保存到本地：${file.name}`);
    return { sessionId, direction: 'download', localPath: `${directory.replace(/[/\\]+$/u, '')}/${file.name}`, remotePath: file.path, overwrite };
  });
}
export function mergeTransfer(current: Transfer[], next: Transfer) {
  const previous = current.find((t) => t.transferId === next.transferId);
  if (previous && (!['queued', 'running'].includes(previous.status) || (previous.status === 'running' && next.status === 'queued') || previous.transferredBytes > next.transferredBytes)) return current;
  return [next, ...current.filter((t) => t.transferId !== next.transferId)].slice(0, 200);
}
export function createSftpUseCases(gateway: SftpGateway) {
  return {
    open: (sessionId: string, browserId: string) => gateway.open(sessionId, browserId),
    async restoreDirectory(browserId: string, initial: DirectoryListing, rememberedPath?: string) {
      if (!rememberedPath || rememberedPath === initial.path) return { listing: initial, notice: null };
      try { return { listing: await gateway.list(browserId, rememberedPath), notice: null }; }
      catch { return { listing: initial, notice: `无法恢复目录 ${rememberedPath}，已返回远程默认目录。` }; }
    },
    close: (browserId: string) => gateway.close(browserId),
    list: (browserId: string, path: string) => gateway.list(browserId, path),
    stat: (browserId: string, path: string) => gateway.stat(browserId, path),
    mkdir: (browserId: string, parent: string, name: string) => gateway.mkdir(browserId, childPath(parent, name)),
    async remove(browserId: string, paths: string[]) { for (const path of paths) await gateway.remove(browserId, path); },
    rename: (browserId: string, path: string, name: string) => gateway.rename(browserId, path, childPath(parentPath(path), name)),
    pickFile: (direction: Parameters<SftpGateway['pickFile']>[0], name: string) => gateway.pickFile(direction, name),
    start: (request: TransferRequest) => gateway.start(request),
    cancel: (id: string) => gateway.cancel(id),
    transfers: () => gateway.transfers(),
    subscribe: (callback: Parameters<SftpGateway['subscribe']>[0]) => gateway.subscribe(callback)
  };
}

