// Development-only fixture: real App/terminal components, simulated gateways, no SSH or credentials.
import { createRoot } from 'react-dom/client';
import { StrictMode } from 'react';
import App from '../src/app/App';
import { useServerStore } from '../src/presentation/stores/server-store';
import { useSshStore } from '../src/presentation/stores/ssh-store';
import { useTerminalStore } from '../src/presentation/stores/terminal-store';
import { useTransferStore } from '../src/presentation/stores/transfer-store';
import { sftpGateway } from '../src/infrastructure/api/sftp-api';
import { terminalGateway } from '../src/infrastructure/api/terminal-api';
import { uploadGateway } from '../src/infrastructure/api/upload-api';
import { useUploadStore } from '../src/presentation/stores/upload-store';
import type { UploadBatch, UploadGateway, UploadItem, UploadRequest, UploadRoot } from '../src/domain/entities/upload';
import type { DirectoryListing, RemoteFile, Transfer, TransferRequest, SftpGateway } from '../src/domain/entities/sftp';
import type { Server, SshSession } from '../src/domain/entities/server';
import type { TerminalInfo, TerminalPacket } from '../src/domain/entities/terminal';
import '../src/presentation/styles/index.css';

const servers: Server[] = ['a', 'b'].map((id) => ({ id, name: `服务器 ${id.toUpperCase()}`, groupId: 'production',
  host: `${id}.fixture.invalid`, port: 22, username: 'fixture', authType: 'password',
  sftpLocalPath: null, sftpRemotePath: null, sortOrder: 0, createdAt: '', updatedAt: '' }));
const sessions: SshSession[] = ['session-a', 'session-a2', 'session-b'].map((sessionId) => ({
  revision: 1, sessionId, serverId: sessionId === 'session-b' ? 'b' : 'a', status: 'connected',
  connectedAt: 1, lastActivityAt: 1, hostKey: null, error: null
}));
const file = (path: string, directory = false): RemoteFile => ({ name: path.split('/').at(-1) ?? '', path,
  isDirectory: directory, fileType: directory ? 'directory' : 'file', size: directory ? 0 : 1048576,
  permissions: directory ? 0o040755 : 0o100644, modifiedAt: 1700000000 });
const defaults: Record<string, string> = { 'session-a': '/home/a', 'session-a2': '/home/a2', 'session-b': '/srv/b' };
const browsers = new Map<string, string>();
const invalidPaths = new Set<string>();
const createdDirectories = new Set<string>();
const calls: { method: string; sessionId?: string; browserId?: string; path?: string; request?: TransferRequest; uploadRequest?: UploadRequest; size?: { cols: number; rows: number }; content?: string; expectedFingerprint?: string; overwrite?: boolean; permissions?: number; recursive?: boolean }[] = [];
let listDelay = 0;
let uploadPaths = ['D:\\fixture\\中文 文件.txt', 'D:\\fixture\\second.txt'];
let holdStarts = false;
let conflictNextInlineSave = false;
let conflictNextExternalSave = false;
const waitingStarts: (() => void)[] = [];
const listing = (path: string): DirectoryListing => ({ path, files: [file(`${path}/目录 文件`, true), file(`${path}/中文 文件.txt`), file(`${path}/notes.txt`), { ...file(`${path}/large.txt`), size: 2 * 1024 * 1024 + 1 }, file(`${path}/binary.bin`), ...[...createdDirectories].filter((directory) => directory.slice(0, directory.lastIndexOf('/')) === path).map((directory) => file(directory, true))] });
Object.assign(sftpGateway, {
  async inspect(request) {
    const source = file(request.direction === 'download' ? request.remotePath : request.localPath);
    const target = file(request.direction === 'download' ? request.localPath : request.remotePath);
    return { source, target: /\(\d+\)|renamed|新名称/u.test(target.name) ? null : { ...target, size: 50, modifiedAt: 1600000000 } };
  },
  async open(sessionId, browserId) {
    calls.push({ method: 'open', sessionId, browserId }); browsers.set(browserId, sessionId);
    return listing(defaults[sessionId]);
  },
  async close(browserId) { calls.push({ method: 'close', browserId }); browsers.delete(browserId); },
  async list(browserId, path) {
    calls.push({ method: 'list', sessionId: browsers.get(browserId), browserId, path });
    if (listDelay) await new Promise((resolve) => setTimeout(resolve, listDelay));
    if (invalidPaths.has(path)) throw new Error('fixture: directory removed');
    return listing(path);
  },
  async stat(_browserId, path) { return file(path); },
  async editRead(_browserId, path) {
    calls.push({ method: 'editRead', path });
    if (path.endsWith('large.txt')) return { kind: 'tooLarge', size: 2 * 1024 * 1024 + 1 };
    if (path.endsWith('binary.bin')) return { kind: 'binary', fingerprint: 'binary-version' };
    return { kind: 'text', content: 'hello\r\nworld', fingerprint: 'original-version' };
  },
  async editSave(_browserId, path, content, expectedFingerprint, overwrite) {
    calls.push({ method: 'editSave', path, content, expectedFingerprint, overwrite });
    if (!overwrite && conflictNextInlineSave) { conflictNextInlineSave = false; throw { code: 'fileChanged' }; }
    return 'saved-version';
  },
  async externalEditOpen(_browserId, path) { const edit = { id: crypto.randomUUID(), fileName: path.split('/').at(-1) ?? '' }; calls.push({ method: 'externalEditOpen', path }); return edit; },
  async externalEditSave(editId, overwrite) { calls.push({ method: 'externalEditSave', path: editId, overwrite }); if (!overwrite && conflictNextExternalSave) { conflictNextExternalSave = false; throw { code: 'fileChanged' }; } return 'saved-version'; },
  async externalEditReload(editId) { calls.push({ method: 'externalEditReload', path: editId }); return { id: crypto.randomUUID(), fileName: 'large.txt' }; },
  async externalEditDiscard(editId) { calls.push({ method: 'externalEditDiscard', path: editId }); },
  async changePermissions(_browserId, path, permissions, recursive) { calls.push({ method: 'changePermissions', path, permissions, recursive }); },
  async mkdir(_browserId, path) { calls.push({ method: 'mkdir', path }); createdDirectories.add(path); },
  async rename(_browserId, _from, _to) {},
  async remove(_browserId, _path) {},
  async pickFile(direction) { return direction === 'upload' ? uploadPaths : ['D:\\fixture\\中文 文件.txt']; },
  async start(request) {
    calls.push({ method: 'start', request });
    if (holdStarts) await new Promise<void>((resolve) => waitingStarts.push(resolve));
    if (request.remotePath.endsWith('/fail.txt')) throw new Error('fixture: queue rejected');
    if (request.direction === 'download' && !request.overwrite && !request.resume && !/\(\d+\)|renamed|新名称/u.test(request.localPath)) throw { code: 'fileExists' };
    return { ...transfer, transferId: crypto.randomUUID(), sessionId: request.sessionId, direction: request.direction, fileName: request.remotePath.split('/').at(-1) ?? '', status: 'queued' };
  },
  async cancel(transferId) { calls.push({ method: 'cancel' }); const t = useTransferStore.getState().transfers.find((t) => t.transferId === transferId); if (t) useTransferStore.getState().update({ ...t, status: 'cancelled' }); }
} satisfies Partial<SftpGateway>);

const batchItems = new Map<string, UploadItem[]>();
Object.assign(uploadGateway, {
  async resolve(batchId, resolution) {
    calls.push({ method: `resolve:${resolution.action}`, path: batchId });
    const batch = structuredClone(useUploadStore.getState().batches.find((b) => b.id === batchId)!);
    for (const root of batch.roots) {
      for (const item of batchItems.get(root.id) ?? []) {
        if (item.status !== 'awaitingConfirmation' || (!resolution.applyAll && item.id !== resolution.itemId)) continue;
        item.status = resolution.action === 'skip' ? 'skipped' : 'pending';
        if (resolution.action === 'rename') item.remotePath += '.renamed';
      }
      root.conflicts = (batchItems.get(root.id) ?? []).filter((item) => item.status === 'awaitingConfirmation').length;
      root.status = root.conflicts ? 'awaitingConfirmation' : 'running';
    }
    useUploadStore.getState().update({ ...batch, revision: batch.revision + 1 });
  },
  async localList(path) {
    const current = path ?? '/local';
    calls.push({ method: 'localList', path: current });
    if (invalidPaths.has(current)) throw new Error('fixture: invalid local directory');
    return { path: current, parent: current === '/local' ? '/' : '/local', files: [
      { path: `${current}/项目 文件`, name: '项目 文件', kind: 'directory', size: 0 },
      { path: `${current}/空目录`, name: '空目录', kind: 'directory', size: 0 },
      { path: `${current}/plain.txt`, name: 'plain.txt', kind: 'file', size: 50 },
      { path: `${current}/large.txt`, name: 'large.txt', kind: 'file', size: 2 * 1024 * 1024 + 1 }
    ] };
  },
  async localReadText(path) { calls.push({ method: 'localReadText', path }); if (path.endsWith('large.txt')) throw { code: 'editFileTooLarge' }; return 'hello\r\nworld'; },
  async localWriteText(path, content) { calls.push({ method: 'localWriteText', path, content }); },
  async localRename(path, name) { calls.push({ method: 'localRename', path, content: name }); },
  async localRemove(path) { calls.push({ method: 'localRemove', path }); },
  async localOpen(path) { calls.push({ method: 'localOpen', path }); },
  async create(request) {
    calls.push({ method: 'uploadCreate', uploadRequest: request });
    const id = crypto.randomUUID();
    const roots: UploadRoot[] = request.localPaths.map((path) => {
      const name = path.split('/').at(-1) ?? ''; const folder = name !== 'plain.txt'; const total = name === '项目 文件' ? 205 : folder ? 0 : 1;
      const rootId = crypto.randomUUID();
      const items: UploadItem[] = Array.from({ length: total }, (_, index) => ({ id: `${rootId}-${index}`, batchId: id, rootId, relativePath: folder ? `${name}/sub/${index}.txt` : name, remotePath: `${request.remoteDirectory}/${name}${folder ? `/sub/${index}.txt` : ''}`, totalBytes: folder ? 100 : 50, transferredBytes: folder ? index < 100 && index !== 0 ? 100 : 0 : 50, speed: 0, status: folder ? index === 0 ? 'awaitingConfirmation' : index < 100 ? 'completed' : 'pending' : 'completed', error: null, transferId: null }));
      if (request.overwrite) for (const item of items) if (item.status === 'awaitingConfirmation') item.status = 'pending';
      for (const item of items) {
        item.source = { ...file(`/local/${item.relativePath}`), size: item.totalBytes };
        item.target = { ...file(item.remotePath), size: 50, modifiedAt: 1600000000 };
      }
      batchItems.set(rootId, items);
      return { id: rootId, name, isDirectory: folder, status: total > 1 ? request.overwrite ? 'running' : 'awaitingConfirmation' : 'completed', totalBytes: total * (folder ? 100 : 50), transferredBytes: total > 1 ? 9900 : total * 50, progress: total > 1 ? 9900 / 20500 * 100 : 100, speed: 0, totalFiles: total, completedFiles: total > 1 ? 99 : total, failedFiles: 0, skippedFiles: 0, cancelledFiles: 0, conflicts: total > 1 && !request.overwrite ? 1 : 0, error: null };
    });
    return { id, sessionId: request.sessionId, remoteDirectory: request.remoteDirectory, revision: 1, roots };
  },
  async list() { return useUploadStore.getState().batches; },
  async items(batchId, rootId, offset) { const items = batchItems.get(rootId) ?? []; return { revision: useUploadStore.getState().batches.find((b) => b.id === batchId)?.revision ?? 1, total: items.length, items: items.slice(offset, offset + 100) }; },
  async decide(batchId, rootId, decision) {
    calls.push({ method: `decide:${decision}`, path: batchId });
    const batch = structuredClone(useUploadStore.getState().batches.find((b) => b.id === batchId)!);
    for (const root of batch.roots) {
      if (rootId && root.id !== rootId) continue;
      root.conflicts = 0; root.status = decision === 'cancel' ? 'cancelled' : 'running';
      for (const item of batchItems.get(root.id) ?? []) if (item.status === 'awaitingConfirmation') item.status = decision === 'overwrite' ? 'pending' : decision === 'skip' ? 'skipped' : 'cancelled';
    }
    useUploadStore.getState().update({ ...batch, revision: batch.revision + 1 });
  },
  async cancel(batchId, rootId, itemId) {
    const batch = structuredClone(useUploadStore.getState().batches.find((b) => b.id === batchId)!);
    for (const root of batch.roots) {
      if (rootId && root.id !== rootId) continue;
      if (!itemId) root.status = 'cancelled';
      if (!itemId) root.conflicts = 0;
      for (const item of batchItems.get(root.id) ?? []) if (!itemId || item.id === itemId) item.status = 'cancelled';
    }
    useUploadStore.getState().update({ ...batch, revision: batch.revision + 1 });
  },
  async subscribe() { return () => {}; }
} satisfies Partial<UploadGateway>);

const streams = new Map<string, { info: TerminalInfo; output: (packet: TerminalPacket) => void }>();
Object.assign(terminalGateway, {
  async open(info, _size, output) {
    streams.set(info.channelId, { info, output });
    output({ ...info, sequence: 1, data: Array.from(new TextEncoder().encode(`中文终端 ${info.sessionId}\r\n`)), closed: false, error: null, exitCode: null });
    return info;
  },
  async write(info, bytes) { const stream = streams.get(info.channelId); stream?.output({ ...info, sequence: 2, data: Array.from(bytes), closed: false, error: null, exitCode: null }); },
  async resize(info, size) { calls.push({ method: 'resize', sessionId: info.sessionId, size }); },
  async close(info) { streams.delete(info.channelId); },
  async acknowledge() {}
} satisfies Partial<typeof terminalGateway>);
useServerStore.setState({ servers, selectedId: 'a', load: async () => {} });
useSshStore.setState({ sessions: Object.fromEntries(sessions.map((s) => [s.sessionId, s])), initialize: async () => () => {} });
const tabs = [['a1', 'session-a', 'a', 'A1'], ['a-shared', 'session-a', 'a', 'A共用'], ['a2', 'session-a2', 'a', 'A2'], ['b', 'session-b', 'b', 'B']]
  .map(([id, sessionId, serverId, title]) => ({ id, sessionId, serverId, title }));
useTerminalStore.setState({ tabs, activeId: 'a1' });
const transfer: Transfer = { transferId: 'test-transfer', sessionId: 'session-a', serverId: 'a', direction: 'upload', fileName: '中文 大文件.tar.gz', totalBytes: 10737418240, transferredBytes: 5368709120, progress: 50, speed: 10485760, status: 'running', error: null, updatedAt: 1 };
useTransferStore.setState({ transfers: [transfer] });

declare global {
  interface Window {
    sftpFixture: {
      calls: typeof calls;
      delayList: (ms: number) => void;
      invalidate: (path: string) => void;
      select: (id: string | null) => void;
      disconnect: (id: string) => void;
      transferStatus: () => string;
      pickPaths: (paths: string[]) => void;
      holdStarts: (hold: boolean) => void;
      batches: () => UploadBatch[];
      staleBatch: () => void;
      conflictNextSave: (mode: 'inline' | 'external') => void;
    };
  }
}
window.sftpFixture = { calls, delayList: (ms) => { listDelay = ms; }, invalidate: (path) => { invalidPaths.add(path); },
  select: (id) => useTerminalStore.getState().select(id),
  disconnect: (id) => { const current = useSshStore.getState().sessions[id]; useSshStore.getState().accept({ ...current, revision: current.revision + 1, status: 'disconnected' }); },
  transferStatus: () => useTransferStore.getState().transfers.find((t) => t.transferId === 'test-transfer')?.status ?? '',
  pickPaths: (paths) => { uploadPaths = paths; },
  holdStarts: (hold) => { holdStarts = hold; if (!hold) waitingStarts.splice(0).forEach((resolve) => resolve()); },
  batches: () => useUploadStore.getState().batches,
  staleBatch: () => { const batch = useUploadStore.getState().batches[0]; if (batch) useUploadStore.getState().update({ ...batch, revision: 0, roots: [] }); },
  conflictNextSave: (mode) => { if (mode === 'inline') conflictNextInlineSave = true; else conflictNextExternalSave = true; }
};
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
