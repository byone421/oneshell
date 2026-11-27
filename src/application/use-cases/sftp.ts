import type { DirectoryListing, RemoteFile, SftpGateway, Transfer, TransferRequest } from '@/domain/entities/sftp';

export function childPath(parent: string, name: string) {
  if (!name || name === '.' || name === '..' || /[/\\\x00-\x1f\x7f]/u.test(name)) throw new Error('文件名不能包含路径分隔符或控制字符。');
  return `${parent.replace(/\/+$/u, '')}/${name}`;
}
export function parentPath(path: string) { return path.replace(/\/+$/u, '').replace(/\/[^/]*$/u, '') || '/'; }
export function downloadRequests(sessionId: string, directory: string, files: RemoteFile[], overwrite: boolean): TransferRequest[] {
  if (!directory || !files.length || files.some((file) => !['file', 'directory'].includes(file.fileType))) throw new Error('请选择普通文件或目录及本地目标目录。');
  return files.map((file) => {
    childPath('/', file.name);
    if (/[<>:"|?*]/u.test(file.name) || /[. ]$/u.test(file.name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(file.name)) throw new Error(`文件名无法安全保存到本地：${file.name}`);
    return { sessionId, direction: 'download', localPath: `${directory.replace(/[/\\]+$/u, '')}/${file.name}`, remotePath: file.path, overwrite };
  });
}
export function mergeTransfer(current: Transfer[], next: Transfer) {
  const previous = current.find((t) => t.transferId === next.transferId);
  if (previous && (!['queued', 'running'].includes(previous.status) || (previous.status === 'running' && next.status === 'queued') || previous.transferredBytes > next.transferredBytes)) return current;
  const merged = [next, ...current.filter((t) => t.transferId !== next.transferId)];
  const active = (transfer: Transfer) => ['queued', 'running'].includes(transfer.status);
  const historyLimit = Math.max(0, 200 - merged.filter(active).length);
  let completed = 0;
  return merged.filter((transfer) => active(transfer) || ++completed <= historyLimit);
}
export function createSftpUseCases(gateway: SftpGateway) {
  return {
    inspect: (request: TransferRequest) => gateway.inspect(request),
    async resolveTarget(request: TransferRequest, newName?: string, reservedPaths: string[] = []) {
      const target = request.direction === 'download' ? request.localPath : request.remotePath;
      const base = target.split(/[/\\]/u).at(-1) ?? '';
      const dot = base.lastIndexOf('.');
      for (let index = 1; index <= 10000; index++) {
        const name = newName || (dot > 0 ? `${base.slice(0, dot)} (${index})${base.slice(dot)}` : `${base} (${index})`);
        childPath('/', name);
        if (request.direction === 'download' && (/[<>:"|?*]/u.test(name) || /[. ]$/u.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name))) throw new Error('请输入有效的本地文件名。');
        const next = { ...request, overwrite: false, resume: false, [request.direction === 'download' ? 'localPath' : 'remotePath']: target.slice(0, target.length - base.length) + name };
        const path = request.direction === 'download' ? next.localPath : next.remotePath;
        if (!reservedPaths.includes(path) && !(await gateway.inspect(next)).target) return next;
        if (newName) throw new Error('该名称已存在，请输入其他名称。');
      }
      throw new Error('无法找到可用文件名。');
    },
    open: (sessionId: string, browserId: string) => gateway.open(sessionId, browserId),
    async restoreDirectory(browserId: string, initial: DirectoryListing, rememberedPath?: string) {
      if (!rememberedPath || rememberedPath === initial.path) return { listing: initial, notice: null };
      try { return { listing: await gateway.list(browserId, rememberedPath), notice: null }; }
      catch { return { listing: initial, notice: `无法恢复目录 ${rememberedPath}，已返回远程默认目录。` }; }
    },
    close: (browserId: string) => gateway.close(browserId),
    list: (browserId: string, path: string) => gateway.list(browserId, path),
    stat: (browserId: string, path: string) => gateway.stat(browserId, path),
    editRead: (browserId: string, path: string) => gateway.editRead(browserId, path),
    editSave: (browserId: string, path: string, content: string, expectedFingerprint: string, overwrite: boolean) => gateway.editSave(browserId, path, content, expectedFingerprint, overwrite),
    externalEditOpen: (browserId: string, path: string) => gateway.externalEditOpen(browserId, path),
    externalEditSave: (editId: string, overwrite: boolean) => gateway.externalEditSave(editId, overwrite),
    externalEditReload: (editId: string) => gateway.externalEditReload(editId),
    externalEditDiscard: (editId: string) => gateway.externalEditDiscard(editId),
    changePermissions: (browserId: string, path: string, permissions: number, recursive: boolean) => gateway.changePermissions(browserId, path, permissions, recursive),
    mkdir: (browserId: string, parent: string, name: string) => gateway.mkdir(browserId, childPath(parent, name)),
    createFile: (browserId: string, parent: string, name: string) => gateway.createFile(browserId, childPath(parent, name)),
    async remove(browserId: string, paths: string[]) { for (const path of paths) await gateway.remove(browserId, path); },
    rename: (browserId: string, path: string, name: string) => gateway.rename(browserId, path, childPath(parentPath(path), name)),
    pickFile: (direction: Parameters<SftpGateway['pickFile']>[0], name: string) => gateway.pickFile(direction, name),
    start: (request: TransferRequest) => gateway.start(request),
    cancel: (id: string) => gateway.cancel(id),
    transfers: () => gateway.transfers(),
    subscribe: (callback: Parameters<SftpGateway['subscribe']>[0]) => gateway.subscribe(callback)
  };
}

