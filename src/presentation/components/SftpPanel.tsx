import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, ChevronDown, ChevronUp, Copy, Download, File, FilePlus, Folder, FolderPlus, Info, KeyRound, Link, Pencil, RefreshCw, Square, SquareCheck, Trash2, Upload, X } from 'lucide-react';
import type { DirectoryListing, EditableFile, ExternalEditInfo, RemoteFile, TransferRequest } from '@/domain/entities/sftp';
import type { Server } from '@/domain/entities/server';
import { downloadRequests, parentPath } from '@/application/use-cases/sftp';
import { uploadActive } from '@/application/use-cases/upload';
import { errorMessage, isDesktop } from '@/infrastructure/api/ssh-api';
import { exchangeSftpWorkspace, windowApi } from '@/infrastructure/api/window-api';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { sftp, useTransferStore } from '@/presentation/stores/transfer-store';
import { uploads, useLocalStore, useUploadStore } from '@/presentation/stores/upload-store';
import { LocalFileBrowser, localDragType } from './LocalFileBrowser';
import { UploadQueue } from './UploadQueue';
import { TransferConflicts } from './TransferConflicts';
import { formatBytes, formatPermissions, formatModified as modified, formatFileType } from './sftp-format';
import { nextFileSort, sortFiles, type FileSortColumn } from './file-sort';
import { FileSortButton } from './FileSortButton';
import { DirectoryTabs } from './DirectoryTabs';
import { EditorLineNumbers } from './EditorLineNumbers';
import { snapshotSftpWorkspace } from '@/presentation/stores/sftp-directory-workspace';
import { useRemoteDirectoryStore } from '@/presentation/stores/remote-directory-store';
import { useI18n } from '@/presentation/i18n';
import { useSftpSettings } from '@/presentation/stores/sftp-settings-store';
import { clipboard } from '@/presentation/clipboard';

type Dialog = { kind: 'mkdir' | 'create-file' | 'rename' | 'delete'; files: RemoteFile[] } | { kind: 'upload'; localPaths: string[]; target: string } | { kind: 'download'; requests: TransferRequest[] };
type InlineEditor = { file: RemoteFile; original: string; draft: string; fingerprint: string; lineEnding: '\n' | '\r\n'; conflict: boolean };
type ExternalEditor = { file: RemoteFile; edit: ExternalEditInfo; conflict: boolean };
type PermissionDialog = { file: RemoteFile; mode: string; recursive: boolean };
const permissionGroups = [
  { label: '所有者', bits: [{ label: '读取', bit: 0o400 }, { label: '写入', bit: 0o200 }, { label: '执行', bit: 0o100 }] },
  { label: '用户组', bits: [{ label: '读取', bit: 0o040 }, { label: '写入', bit: 0o020 }, { label: '执行', bit: 0o010 }] },
  { label: '其他人', bits: [{ label: '读取', bit: 0o004 }, { label: '写入', bit: 0o002 }, { label: '执行', bit: 0o001 }] }
];
function permissionText(mode: number) { return (mode & 0o777).toString(8).padStart(3, '0'); }
function parsePermissionText(mode: string) { return /^[0-7]{3}$/u.test(mode) ? Number.parseInt(mode, 8) : null; }
function serializedDraft(editor: InlineEditor) {
  const normalized = editor.draft.replace(/\r\n?/gu, '\n');
  return editor.lineEnding === '\r\n' ? normalized.replace(/\n/gu, '\r\n') : normalized;
}
function indentSelection(value: string, selectionStart: number, selectionEnd: number, outdent: boolean) {
  const start = value.lastIndexOf('\n', selectionStart - 1) + 1;
  const selectedEnd = selectionEnd > selectionStart && value[selectionEnd - 1] === '\n' ? selectionEnd - 1 : selectionEnd;
  const lineEnd = value.indexOf('\n', selectedEnd);
  const end = lineEnd < 0 ? value.length : lineEnd;
  const lines = value.slice(start, end).split('\n');
  let removedAtCaret = 0;
  const updated = lines.map((line, index) => {
    if (!outdent) return `\t${line}`;
    const indent = line.match(/^(?:\t| {1,4})/u)?.[0] ?? '';
    if (index === 0) removedAtCaret = Math.min(indent.length, Math.max(0, selectionStart - start));
    return line.slice(indent.length);
  }).join('\n');
  const nextValue = value.slice(0, start) + updated + value.slice(end);
  if (selectionStart === selectionEnd) {
    const caret = outdent ? selectionStart - removedAtCaret : selectionStart + 1;
    return { value: nextValue, selectionStart: caret, selectionEnd: caret };
  }
  return { value: nextValue, selectionStart: start, selectionEnd: start + updated.length };
}
const statusText = { queued: '排队中', running: '传输中', completed: '已完成', failed: '失败', cancelled: '已取消' };

export interface SftpPanelHandle { prepareClose: () => Promise<boolean>; resume: () => void }

export function SftpPanel({ sessionId, servers, queueHeight, onQueueHeight, standalone = false, onInteractionLockChange, closeRef }: { closeRef?: Ref<SftpPanelHandle>; onInteractionLockChange?: (locked: boolean) => void; sessionId: string | null; servers: Server[]; queueHeight: number; onQueueHeight: (height: number) => void; standalone?: boolean }) {
  const { t } = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  const browsersRef = useRef<HTMLDivElement>(null);
  const [localLocked, setLocalLocked] = useState(false);
  const [localWidth, setLocalWidth] = useState(50);
  const paneView = useSftpSettings((state) => state.paneView);
  const [queueVisible, setQueueVisible] = useState(false);
  const sessions = useSshStore((s) => s.sessions);
  const session = sessionId ? sessions[sessionId] : undefined;
  const server = servers.find((server) => server.id === session?.serverId);
  const initialRemotePaths = server?.sftpRemotePaths;
  const [browserId, setBrowserId] = useState<string | null>(null);
  const defaultListing = useRef<DirectoryListing | null>(null);
  const openingBrowser = useRef<Promise<string | null>>(Promise.resolve(null));
  const closingWindow = useRef(false);
  const [closing, setClosing] = useState(false);
  const remote = useRemoteDirectoryStore();
  const { path, pathInput, sort, selected, loading, tabs, id: activeTabId } = remote;
  const files = remote.listing?.files ?? [];
  const remoteList = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (remoteList.current) remoteList.current.scrollTop = useRemoteDirectoryStore.getState().scrollTop; }, [activeTabId, remote.listing]);
  const setPathInput = (pathInput: string) => remote.patch({ pathInput });
  const setSelected = (value: string[] | ((current: string[]) => string[])) => remote.patch({ selected: typeof value === 'function' ? value(useRemoteDirectoryStore.getState().selected) : value });
  const changeSort = (column: FileSortColumn) => remote.patch({ sort: nextFileSort(sort, column) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [name, setName] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; files: RemoteFile[] } | null>(null);
  const [properties, setProperties] = useState<RemoteFile | null>(null);
  const [permissionDialog, setPermissionDialog] = useState<PermissionDialog | null>(null);
  const [editor, setEditor] = useState<InlineEditor | null>(null);
  const editorTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [editNotice, setEditNotice] = useState<{ file: RemoteFile; result: Extract<EditableFile, { kind: 'tooLarge' | 'binary' }> } | null>(null);
  const [externalEditor, setExternalEditor] = useState<ExternalEditor | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<'inline' | 'external' | null>(null);
  const [retry, setRetry] = useState(0);
  const requestVersion = useRef(0);
  const context = useRef<string | null>(null);
  const dialogRef = useRef<HTMLFormElement>(null);
  const alive = useRef(true);
  const transfers = useTransferStore((s) => s.transfers);
  const downloads = useTransferStore((s) => s.downloads);
  const transfersPending = useRef(downloads.length > 0);
  transfersPending.current = downloads.length > 0;
  const localPath = useLocalStore((s) => s.listing?.path);
  const localLoading = useLocalStore((s) => s.loading);
  const batches = useUploadStore((s) => s.batches);
  const visibleTransfers = transfers.filter((transfer) => !transfer.uploadBatchId || !batches.some((batch) => batch.id === transfer.uploadBatchId));
  const activeTransfers = visibleTransfers.filter((transfer) => transfer.status === 'queued' || transfer.status === 'running' || transfer.status === 'failed');
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const isConnected = session?.status === 'connected';
  const interactionLocked = closing || localLocked || busy || Boolean(dialog || permissionDialog || editor || externalEditor || editNotice || confirmDiscard);
  const lockRef = useRef(interactionLocked);
  lockRef.current = interactionLocked;
  useEffect(() => { onInteractionLockChange?.(interactionLocked); return () => onInteractionLockChange?.(false); }, [interactionLocked, onInteractionLockChange]);
  const chosen = files.filter((file) => selected.includes(file.path));
  const allSelected = files.length > 0 && chosen.length === files.length;
  const selectAllLabel = t(allSelected ? '取消全选' : '全选');
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const resume = useCallback(() => { closingWindow.current = false; setClosing(false); setRetry((value) => value + 1); }, []);
  const prepareClose = useCallback(async () => {
    if (closingWindow.current) return false;
    closingWindow.current = true;
    if (transfersPending.current) { closingWindow.current = false; setError('请先处理待确认或失败的下载，再关闭窗口。'); return false; }
    if (lockRef.current) { closingWindow.current = false; setError('请先完成或取消当前文件操作，再关闭窗口。'); return false; }
    setClosing(true);
    try {
      requestVersion.current++;
      if (sessionId) await exchangeSftpWorkspace(sessionId, snapshotSftpWorkspace(sessionId));
      const id = context.current ?? await openingBrowser.current;
      if (id) await sftp.close(id);
      context.current = null; setBrowserId(null);
      return true;
    } catch (error) { closingWindow.current = false; setClosing(false); setError(errorMessage(error)); return false; }
  }, [sessionId]);
  useImperativeHandle(closeRef, () => ({ prepareClose, resume }), [prepareClose, resume]);
  useEffect(() => {
    if (!standalone || !isDesktop()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void windowApi.onCloseRequest(prepareClose).then((cleanup) => {
      if (disposed) cleanup(); else stop = cleanup;
    }).catch((error: unknown) => { if (!disposed) setError(errorMessage(error)); });
    return () => { disposed = true; stop?.(); };
  }, [standalone, prepareClose]);
  useEffect(() => {
    if (!dialog) return;
    const previous = document.activeElement;
    dialogRef.current?.querySelector<HTMLElement>('input, button')?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [dialog]);
  useEffect(() => {
    context.current = null;
    defaultListing.current = null;
    setDialog(null); setMenu(null); setProperties(null); setPermissionDialog(null); setBrowserId(null); setBusy(false); setError(null);
    requestVersion.current++;
    if (!isConnected || !sessionId) return;
    useRemoteDirectoryStore.getState().openContext(sessionId, initialRemotePaths);
    const active = useRemoteDirectoryStore.getState();
    const id = crypto.randomUUID();
    let disposed = false;
    active.patch({ loading: true }); setError(null);
    const opening = sftp.open(sessionId, id).then(async (initial) => {
      if (disposed || closingWindow.current) { await sftp.close(id).catch(() => undefined); return null; }
      defaultListing.current = initial;
      const target = active.path || initialRemotePaths?.[0];
      const { listing, notice } = await sftp.restoreDirectory(id, initial, target);
      if (disposed || closingWindow.current) { await sftp.close(id).catch(() => undefined); return null; }
      const state = useRemoteDirectoryStore.getState();
      if (state.context !== sessionId || state.id !== active.id) { await sftp.close(id).catch(() => undefined); return null; }
      state.patch({ listing, path: listing.path, pathInput: !active.listing || notice ? listing.path : state.pathInput,
        selected: state.selected.filter((path) => listing.files.some((file) => file.path === path)) });
      setError(notice);
      context.current = id; setBrowserId(id);
      return id;
    }).catch((e: unknown) => { if (!disposed) setError(errorMessage(e)); return null; })
      .finally(() => { if (!disposed && useRemoteDirectoryStore.getState().id === active.id) useRemoteDirectoryStore.getState().patch({ loading: false }); });
    openingBrowser.current = opening;
    void opening;
    return () => {
      disposed = true;
      context.current = null;
      requestVersion.current++;
      void sftp.close(id).catch(() => undefined);
      useLocalStore.getState().resetContext(sessionId);
      useRemoteDirectoryStore.getState().resetContext(sessionId);
    };
  }, [sessionId, isConnected, retry, initialRemotePaths]);
  const navigate = useCallback(async (target: string, preserve = false) => {
    if (!browserId || closingWindow.current) return;
    const version = ++requestVersion.current;
    const state = useRemoteDirectoryStore.getState();
    const tabId = state.id;
    const matches = () => version === requestVersion.current && alive.current &&
      useRemoteDirectoryStore.getState().context === sessionId && useRemoteDirectoryStore.getState().id === tabId;
    state.patch({ loading: true, error: null }); setError(null); setMenu(null); setProperties(null);
    try {
      const listing = await sftp.list(browserId, target);
      if (!matches() || closingWindow.current) return;
      const current = useRemoteDirectoryStore.getState();
      current.patch({ listing, path: listing.path, ...(preserve ? {
        selected: current.selected.filter((path) => listing.files.some((file) => file.path === path))
      } : { pathInput: listing.path, selected: [], scrollTop: 0 }) });
    } catch (e) {
      if (!matches()) return;
      const current = useRemoteDirectoryStore.getState();
      const isUnloadedDefault = !current.listing && Boolean(initialRemotePaths?.includes(target)) && defaultListing.current;
      if (isUnloadedDefault && browserId && defaultListing.current) {
        const fallback = await sftp.restoreDirectory(browserId, defaultListing.current, target);
        if (!matches() || closingWindow.current) return;
        current.patch({ listing: fallback.listing, path: fallback.listing.path, pathInput: fallback.listing.path, selected: [] });
        setError(fallback.notice);
        return;
      }
      const message = errorMessage(e);
      current.patch({ error: message });
      setError(message);
    }
    finally { if (matches()) useRemoteDirectoryStore.getState().patch({ loading: false }); }
  }, [browserId, sessionId]);
  const changeTab = (action: () => void) => {
    if (interactionLocked || closingWindow.current) return;
    requestVersion.current++;
    action();
    const state = useRemoteDirectoryStore.getState();
    state.patch({ loading: false });
    setMenu(null); setProperties(null); setError(null);
    if (state.path) void navigate(state.path, true);
  };
  // Refresh completed uploads, including transfers which finished while the drawer was closed.
  const completion = transfers.filter((t) => t.sessionId === sessionId && t.direction === 'upload' && t.status === 'completed').map((t) => t.transferId).sort().join(',') + batches.filter((b) => b.sessionId === sessionId).flatMap((b) => b.roots.map((r) => `${r.id}:${r.completedFiles}:${r.status === 'completed'}`)).join(',');
  const previousCompletion = useRef(completion);
  const refreshPath = useRef(path);
  refreshPath.current = path;
  useEffect(() => {
    const changed = previousCompletion.current !== completion;
    previousCompletion.current = completion;
    if (changed && browserId && refreshPath.current) void navigate(refreshPath.current, true);
  }, [completion, browserId, navigate]);
  const report = (e: unknown) => { if (alive.current) setError(errorMessage(e)); };
  const upload = (localPaths: string[], target = path) => {
    if (closingWindow.current || !sessionId || !isConnected || !browserId || !localPaths.length) return;
    setError(null); setDialog({ kind: 'upload', localPaths, target });
  };
  const drop = (event: DragEvent<HTMLElement>, target: string) => {
    if (!event.dataTransfer.types.includes(localDragType)) return;
    event.preventDefault(); event.stopPropagation(); setDropTarget(null);
    try {
      const paths: unknown = JSON.parse(event.dataTransfer.getData(localDragType));
      if (!Array.isArray(paths) || !paths.every((path): path is string => typeof path === 'string')) throw new Error('拖放内容无效。');
      if (!busy && !loading) void upload(paths, target);
    } catch (error) { report(error); }
  };
  const download = (items: RemoteFile[]) => {
    if (closingWindow.current || !sessionId || !localPath || localLoading) return;
    setMenu(null); setError(null);
    try {
      setDialog({ kind: 'download', requests: downloadRequests(sessionId, localPath, items, false) });
    } catch (e) { report(e); }
  };
  const openInlineEditor = async (file: RemoteFile) => {
    setMenu(null); setError(null);
    if (!browserId || busy || file.fileType !== 'file') return;
    const id = browserId;
    setBusy(true);
    try {
      const result = await sftp.editRead(id, file.path);
      if (context.current !== id || !alive.current) return;
      if (result.kind !== 'text') { setEditNotice({ file, result }); return; }
      const draft = result.content.replace(/\r\n/gu, '\n');
      setEditor({ file, original: draft, draft, fingerprint: result.fingerprint, lineEnding: result.content.includes('\r\n') ? '\r\n' : '\n', conflict: false });
    } catch (e) {
      if (context.current === id && e && typeof e === 'object' && 'code' in e && e.code === 'editFileTooLarge') setEditNotice({ file, result: { kind: 'tooLarge', size: file.size ?? 2 * 1024 * 1024 + 1 } });
      else if (context.current === id) report(e);
    }
    finally { if (alive.current && context.current === id) setBusy(false); }
  };
  const openSystemEditor = async (file: RemoteFile) => {
    setMenu(null); setEditNotice(null); setError(null);
    if (!browserId || busy || file.fileType !== 'file') return;
    const id = browserId;
    setBusy(true);
    try {
      const edit = await sftp.externalEditOpen(id, file.path);
      if (context.current !== id || !alive.current) { void sftp.externalEditDiscard(edit.id); return; }
      setExternalEditor({ file, edit, conflict: false });
    } catch (e) { if (context.current === id) report(e); }
    finally { if (alive.current && context.current === id) setBusy(false); }
  };
  const saveInline = async (overwrite = false) => {
    if (!editor || !browserId || busy) return;
    const id = browserId;
    setBusy(true); setError(null);
    try {
      await sftp.editSave(id, editor.file.path, serializedDraft(editor), editor.fingerprint, overwrite);
      if (context.current === id && alive.current) { setEditor(null); await navigate(path); }
    } catch (e) {
      if (e && typeof e === 'object' && 'code' in e && e.code === 'fileChanged') setEditor((current) => current ? { ...current, conflict: true } : current);
      else report(e);
    } finally { if (alive.current && context.current === id) setBusy(false); }
  };
  const reloadInline = async () => {
    if (!editor || !browserId || busy) return;
    setBusy(true);
    try {
      const result = await sftp.editRead(browserId, editor.file.path);
      if (result.kind !== 'text') { setError(result.kind === 'tooLarge' ? '远程文件现在超过 2 MiB，无法在内置编辑器中重新加载。' : '远程文件现在不是 UTF-8 文本，无法在内置编辑器中重新加载。'); return; }
      const draft = result.content.replace(/\r\n/gu, '\n');
      setEditor({ ...editor, original: draft, draft, fingerprint: result.fingerprint, lineEnding: result.content.includes('\r\n') ? '\r\n' : '\n', conflict: false }); setError(null);
    } catch (e) { report(e); }
    finally { setBusy(false); }
  };
  const saveExternal = async (overwrite = false) => {
    if (!externalEditor || busy) return;
    const current = externalEditor;
    setBusy(true); setError(null);
    try {
      await sftp.externalEditSave(current.edit.id, overwrite);
      setExternalEditor(null);
      if (browserId) await navigate(path);
    } catch (e) {
      if (e && typeof e === 'object' && 'code' in e && e.code === 'fileChanged') setExternalEditor((value) => value ? { ...value, conflict: true } : value);
      else report(e);
    } finally { setBusy(false); }
  };
  const reloadExternal = async () => {
    if (!externalEditor || busy) return;
    setBusy(true);
    try {
      const edit = await sftp.externalEditReload(externalEditor.edit.id);
      setExternalEditor({ ...externalEditor, edit, conflict: false }); setError(null);
    } catch (e) { report(e); }
    finally { setBusy(false); }
  };
  const discardExternal = async () => {
    if (!externalEditor || busy) return;
    setBusy(true);
    try { await sftp.externalEditDiscard(externalEditor.edit.id); setExternalEditor(null); setConfirmDiscard(null); }
    catch (e) { report(e); }
    finally { setBusy(false); }
  };
  const action = (kind: 'mkdir' | 'create-file' | 'rename' | 'delete', items = chosen) => {
    setMenu(null); setName(kind === 'rename' ? items[0]?.name ?? '' : ''); setDialog({ kind, files: items });
  };
  const submit = async () => {
    if (!dialog || !browserId) return;
    setBusy(true); setError(null);
    try {
      if (dialog.kind === 'mkdir') await sftp.mkdir(browserId, path, name);
      else if (dialog.kind === 'create-file') await sftp.createFile(browserId, path, name);
      else if (dialog.kind === 'rename') await sftp.rename(browserId, dialog.files[0].path, name);
      else if (dialog.kind === 'delete') await sftp.remove(browserId, dialog.files.map((f) => f.path));
      else if (dialog.kind === 'upload' && sessionId) {
        setQueueVisible(true);
        useUploadStore.getState().update(await uploads.create({ sessionId, remoteDirectory: dialog.target, localPaths: dialog.localPaths, overwrite: false }));
      }
      else if (dialog.kind === 'download') {
        setQueueVisible(true);
        setDialog(null);
        const batchId = crypto.randomUUID();
        await Promise.all(dialog.requests.map((request) => useTransferStore.getState().download(request, undefined, batchId)));
      }
      if (context.current !== browserId || !alive.current) return;
      setDialog(null);
      if (dialog.kind !== 'upload' && dialog.kind !== 'download') await navigate(path);
    } catch (e) { if (context.current === browserId) { if (dialog.kind === 'delete') await navigate(path); report(e); } }
    finally { if (alive.current && context.current === browserId) setBusy(false); }
  };
  const inspect = async (file: RemoteFile) => {
    setMenu(null);
    if (!browserId) return;
    const version = requestVersion.current;
    try { const result = await sftp.stat(browserId, file.path); if (context.current === browserId && alive.current && version === requestVersion.current) setProperties(result); } catch (e) { if (context.current === browserId && version === requestVersion.current) report(e); }
  };
  const openPermissionDialog = async (file: RemoteFile) => {
    setMenu(null);
    if (!browserId || busy || !['file', 'directory'].includes(file.fileType)) return;
    const id = browserId;
    setBusy(true); setError(null);
    try {
      const current = await sftp.stat(id, file.path);
      if (context.current !== id || !alive.current) return;
      if (!['file', 'directory'].includes(current.fileType) || current.permissions === null) throw new Error('服务器未提供可修改的 Unix 权限信息。');
      setPermissionDialog({ file: current, mode: permissionText(current.permissions), recursive: false });
    } catch (e) { if (context.current === id) report(e); }
    finally { if (alive.current && context.current === id) setBusy(false); }
  };
  const togglePermission = (bit: number, checked: boolean) => setPermissionDialog((current) => {
    if (!current) return current;
    const mode = parsePermissionText(current.mode);
    if (mode === null) return current;
    return { ...current, mode: permissionText(checked ? mode | bit : mode & ~bit) };
  });
  const savePermissions = async () => {
    if (!permissionDialog || !browserId || busy) return;
    const mode = parsePermissionText(permissionDialog.mode);
    if (mode === null) return;
    const id = browserId;
    setBusy(true); setError(null);
    try {
      await sftp.changePermissions(id, permissionDialog.file.path, mode, permissionDialog.recursive);
      if (context.current === id && alive.current) { setPermissionDialog(null); await navigate(path); }
    } catch (e) { if (context.current === id) report(e); }
    finally { if (alive.current && context.current === id) setBusy(false); }
  };
  const toggle = (path: string) => { setProperties(null); setSelected((current) => current.includes(path) ? current.filter((item) => item !== path) : [...current, path]); };
  const resizeQueue = (y: number) => {
    const box = panelRef.current?.getBoundingClientRect();
    if (box?.height) onQueueHeight(Math.max(15, Math.min(70, (box.bottom - y) / box.height * 100)));
  };
  const resizeBrowsers = (x: number) => {
    const box = browsersRef.current?.getBoundingClientRect();
    if (box && box.width > 6) setLocalWidth(Math.max(0, Math.min(100, (x - box.left - 3) / (box.width - 6) * 100)));
  };
  return <div ref={panelRef} inert={closing} className="sftp-panel" onClick={() => menu && setMenu(null)}>
    <div ref={browsersRef} className="sftp-browsers" data-pane-view={paneView} style={{ '--local-width': `${localWidth}fr`, '--remote-width': `${100 - localWidth}fr` } as CSSProperties}>
    <LocalFileBrowser onLockChange={setLocalLocked} sessionId={sessionId} initialPaths={server?.sftpLocalPaths} tabsLocked={closing || Boolean(dialog || permissionDialog || editor || externalEditor || editNotice || confirmDiscard)} canUpload={Boolean(browserId && isConnected && !busy && !loading)} onUpload={(paths) => void upload(paths)} />
    <div className="sftp-browser-resizer" role="separator" tabIndex={0} aria-label={t('调整本地和远程文件区域宽度')} aria-orientation="vertical" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(localWidth)}
      onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resizeBrowsers(e.clientX); }}
      onPointerUp={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }}
      onKeyDown={(e) => { if (['ArrowLeft', 'ArrowRight', 'Home'].includes(e.key)) { e.preventDefault(); e.stopPropagation(); setLocalWidth(e.key === 'Home' ? 50 : Math.max(0, Math.min(100, localWidth + (e.key === 'ArrowRight' ? 5 : -5)))); } }} />
    <div className={`sftp-browser ${dropTarget === path ? 'upload-drop-target' : ''}`} aria-label={t('远程文件')}
      onDragOver={(event) => { if (event.dataTransfer.types.includes(localDragType) && browserId && !busy) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDropTarget(path); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget instanceof Node ? event.relatedTarget : null)) setDropTarget(null); }}
      onDrop={(event) => drop(event, path)}>
    <div className="sftp-session file-pane-heading"><span className={`status-dot ${isConnected ? 'connected' : ''}`} /><strong title={server?.name}>{t('远程')} · {sessionId ? server?.name ?? 'SSH' : t('未选择终端')}</strong>
      {isConnected && <DirectoryTabs label={t('远程')} tabs={tabs} activeId={activeTabId} disabled={!browserId || interactionLocked}
        onSelect={(id) => { if (id !== activeTabId) changeTab(() => useRemoteDirectoryStore.getState().activateTab(id)); }}
        onAdd={() => changeTab(() => useRemoteDirectoryStore.getState().addTab())}
        onClose={(id) => { if (id === activeTabId) changeTab(() => useRemoteDirectoryStore.getState().closeTab(id)); else if (!interactionLocked) useRemoteDirectoryStore.getState().closeTab(id); }} />}
      <span className="sftp-session-status">{t(isConnected ? '已连接' : sessionId ? '未连接' : '—')}</span>{sessionId && <small title={sessionId}>{sessionId.slice(0, 8)}</small>}
    </div>
    {!isConnected ? <p className="sftp-empty">{t(!sessionId ? '请选择终端标签，文件面板将跟随当前终端。' : isDesktop() ? '当前终端的 SSH 未连接，请先连接或重连。' : 'SFTP 文件管理需要桌面版。')}</p> : <>
      <form className="sftp-path" onSubmit={(e) => { e.preventDefault(); if (!busy) void navigate(pathInput); }}>
        <button type="button" className="icon-button" title={t('上级目录')} aria-label={t('上级目录')} disabled={!browserId || busy || loading || path === '/'} onClick={() => void navigate(parentPath(path))}><ArrowUp size={15} /></button>
        <input aria-label={t('远程路径')} value={pathInput} placeholder="/" onChange={(e) => setPathInput(e.target.value)} disabled={!browserId || busy} />
        <button type="button" className="icon-button" title={t('刷新')} aria-label={t('刷新')} disabled={!browserId || busy || loading} onClick={() => void navigate(path)}><RefreshCw size={14} className={loading ? 'sftp-spinning' : ''} /></button>
      </form>
      <div className="sftp-toolbar">
        <button className="icon-button" title={t('新建文件')} aria-label={t('新建文件')} disabled={!browserId || busy || loading} onClick={() => action('create-file')}><FilePlus size={15} /></button>
        <button className="icon-button" title={t('新建目录')} aria-label={t('新建目录')} disabled={!browserId || busy || loading} onClick={() => action('mkdir')}><FolderPlus size={15} /></button>
        <button className="icon-button" title={t('下载选中项到本地目录')} aria-label={t('下载选中文件')} disabled={!chosen.length || chosen.some((file) => !['file', 'directory'].includes(file.fileType)) || !localPath || localLoading || busy || loading || !browserId} onClick={() => download(chosen)}><Download size={15} /></button>
        <button className="icon-button" title={t('重命名')} aria-label={t('重命名')} disabled={chosen.length !== 1 || busy} onClick={() => action('rename')}><Pencil size={14} /></button>
        <button className="icon-button" title={t('删除选中项')} aria-label={t('删除选中项')} disabled={!chosen.length || busy} onClick={() => action('delete')}><Trash2 size={14} /></button>
        <button className="icon-button" title={selectAllLabel} aria-label={selectAllLabel} disabled={!files.length || !browserId || busy || loading}
          onClick={() => { setProperties(null); setSelected(allSelected ? [] : files.map((file) => file.path)); }}>
          {allSelected ? <SquareCheck size={15} aria-hidden="true" /> : <Square size={15} aria-hidden="true" />}
        </button>
        <small className="sftp-file-count">{t('{selected}项选中，总共{total}项', { selected: chosen.length, total: files.length })}</small>
      </div>
      <div ref={remoteList} onScroll={(event) => remote.patch({ scrollTop: event.currentTarget.scrollTop })} className="sftp-files" aria-busy={loading}>
        <table aria-label={t('远程文件列表')}><thead><tr>{([{ column: 'name', label: '名称' }, { column: 'size', label: '大小' }, { column: 'type', label: '类型' }, { column: 'modified', label: '修改时间' }, { column: 'permissions', label: '权限' }, { column: 'owner', label: '所有者' }] as const).map(({ column, label }) => <th key={column} aria-sort={sort?.column === column ? sort.direction : undefined}><FileSortButton column={column} label={t(label)} sort={sort} onSort={changeSort} /></th>)}</tr></thead><tbody>
          {sortFiles(files, sort).map((file) => <tr key={file.path} className={`${selected.includes(file.path) ? 'selected' : ''} ${dropTarget === file.path ? 'upload-drop-target' : ''}`} aria-selected={selected.includes(file.path)}
            onDragOver={(event) => { if (file.fileType === 'directory' && event.dataTransfer.types.includes(localDragType) && browserId && !busy) { event.preventDefault(); event.stopPropagation(); setDropTarget(file.path); } }}
            onDrop={(event) => { if (file.fileType === 'directory') drop(event, file.path); }}
            onClick={() => toggle(file.path)}
            onDoubleClick={() => { if (!busy && !loading && (file.isDirectory || file.fileType === 'symlink')) void navigate(file.path); }}
            onContextMenu={(e) => { e.preventDefault(); const items = selected.includes(file.path) ? chosen : [file]; setSelected(items.map((f) => f.path)); setMenu({ x: Math.max(8, Math.min(e.clientX, window.innerWidth - 168)), y: Math.max(8, Math.min(e.clientY, window.innerHeight - 320)), files: items }); }}>
            <td title={`${file.name}\n${t('修改时间')}：${modified(file.modifiedAt)}`}><div className="sftp-file-name"><input type="checkbox" aria-label={`${t('选择')} ${file.name}`} checked={selected.includes(file.path)} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onChange={() => toggle(file.path)} />
              {file.isDirectory ? <Folder size={15} /> : file.fileType === 'symlink' ? <Link size={14} /> : <File size={14} />}
              <button onClick={(e) => { e.stopPropagation(); toggle(file.path); }} onKeyDown={(e) => { if (e.key === 'Enter' && !busy && (file.isDirectory || file.fileType === 'symlink')) void navigate(file.path); }}>{file.name}</button></div></td>
            <td>{file.isDirectory ? '—' : formatBytes(file.size)}</td><td>{t(formatFileType(file.fileType))}</td><td>{modified(file.modifiedAt)}</td><td className="sftp-permissions">{formatPermissions(file)}</td><td>{file.ownerName ?? t('未知')}</td>
          </tr>)}
        </tbody></table>
        {!files.length && <p className="sftp-empty">{t(loading ? '读取目录中…' : browserId ? '空目录' : 'SFTP 尚未连接')}</p>}
        {!browserId && !loading && <button className="secondary-button" onClick={() => setRetry((value) => value + 1)}>{t('重试')}</button>}
      </div>
      {chosen.length === 1 && <button className="sftp-selection" title={t('文件属性')} onClick={() => void inspect(chosen[0])}><Info size={13} /><span>{chosen[0].name} · {modified(chosen[0].modifiedAt)}</span></button>}
      {properties && <dl className="sftp-properties"><dt>{t('路径')}</dt><dd>{properties.path}</dd><dt>{t('类型')}</dt><dd>{t({ file: '文件', directory: '目录', symlink: '符号链接', unknown: '特殊 / 未知' }[properties.fileType])}</dd><dt>{t('大小')}</dt><dd>{formatBytes(properties.size)}</dd><dt>{t('权限')}</dt><dd>{formatPermissions(properties)}</dd><dt>{t('修改时间')}</dt><dd>{modified(properties.modifiedAt)}</dd></dl>}
    </>}
    {error && <p className="sftp-error" role="alert">{t(error)}{remote.error && <button onClick={() => void navigate(path, true)}>{t('重试')}</button>}</p>}
    </div>
    </div>
    {queueVisible && <div className="sftp-queue-resizer" role="separator" tabIndex={0} aria-label="调整传输队列高度" aria-orientation="horizontal" aria-valuemin={15} aria-valuemax={70} aria-valuenow={Math.round(queueHeight)}
      onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resizeQueue(e.clientY); }}
      onPointerUp={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }}
      onKeyDown={(e) => { if (['ArrowUp', 'ArrowDown', 'Home'].includes(e.key)) { e.preventDefault(); e.stopPropagation(); onQueueHeight(e.key === 'Home' ? 35 : Math.max(15, Math.min(70, queueHeight + (e.key === 'ArrowUp' ? 5 : -5)))); } }} />}
    <section className={`sftp-transfers ${queueVisible ? '' : 'collapsed'}`} style={queueVisible ? { flexBasis: `${queueHeight}%` } : undefined} aria-label={t('传输队列')}><div className="sftp-queue-heading"><strong>{t('传输队列')}</strong><span className="sftp-queue-actions"><small>{batches.flatMap((b) => b.roots).filter((r) => uploadActive(r.status)).length + activeTransfers.filter((t) => t.status !== 'failed').length} {t('项进行中')}</small><button className="icon-button" title={t(queueVisible ? '隐藏传输队列' : '显示传输队列')} aria-label={t(queueVisible ? '隐藏传输队列' : '显示传输队列')} aria-expanded={queueVisible} onClick={() => setQueueVisible((visible) => !visible)}>{queueVisible ? <ChevronDown size={15} /> : <ChevronUp size={15} />}</button></span></div>
      {queueVisible && <>
      {!activeTransfers.length && !downloads.length && !batches.some((batch) => batch.roots.some((root) => uploadActive(root.status))) && <p className="sftp-empty">{t('暂无传输任务')}</p>}
      {downloads.map((item) => <div className="sftp-transfer" key={item.id}>
        <div className="sftp-transfer-title"><Download size={13} /><span title={item.request.localPath}>{item.request.remotePath.split('/').at(-1)}</span><small>{t(item.status === 'awaitingConfirmation' ? '待确认覆盖' : item.status === 'starting' ? '提交中' : '失败')}</small></div>
        <div className="sftp-transfer-detail"><span>{item.request.localPath}</span><span title={item.request.sessionId}>{sessions[item.request.sessionId] ? servers.find((server) => server.id === sessions[item.request.sessionId].serverId)?.name ?? 'SSH' : 'SSH'} · {item.request.sessionId.slice(0, 8)}</span></div>
        {item.error && <p className="sftp-error">{t(item.error)}</p>}
        {item.status === 'failed' && <button className="secondary-button" onClick={() => useTransferStore.getState().skipDownload(item.id)}>{t('移除')}</button>}
      </div>)}
      <UploadQueue servers={servers} />
      {activeTransfers.map((transfer) => <div className={`sftp-transfer ${transfer.status}`} key={transfer.transferId}>
        <div className="sftp-transfer-title">{transfer.direction === 'upload' ? <Upload size={13} /> : <Download size={13} />}<span title={transfer.fileName}>{transfer.fileName}</span><small>{t(statusText[transfer.status])}</small>{(transfer.status === 'queued' || transfer.status === 'running') && <button className="icon-button" title={t('取消传输')} aria-label={`${t('取消传输')} ${transfer.fileName}`} onClick={() => void sftp.cancel(transfer.transferId).catch(report)}><X size={13} /></button>}</div>
        <progress max={100} value={transfer.progress} aria-label={`${transfer.fileName} ${t('传输进度')}`} />
        <div className="sftp-transfer-detail"><span>{formatBytes(transfer.transferredBytes)} / {formatBytes(transfer.totalBytes)}</span><span>{transfer.status === 'running' ? `${formatBytes(Math.round(transfer.speed))}/s` : servers.find((s) => s.id === transfer.serverId)?.name ?? 'SSH'}</span></div>
        {transfer.error && <p className="sftp-error">{t(transfer.error)}</p>}
      </div>)}
      </>}
    </section>
    {menu && !interactionLocked && createPortal(<div className="sftp-context" role="menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') setMenu(null); }}>
      {menu.files.length === 1 && menu.files[0].isDirectory && <button role="menuitem" disabled={busy} onClick={() => { const path = menu.files[0].path; changeTab(() => useRemoteDirectoryStore.getState().addTab(path)); }}><Folder size={14} />{t('在新页签打开')}</button>}
      <button role="menuitem" disabled={busy || localLoading || !localPath || menu.files.some((file) => !['file', 'directory'].includes(file.fileType))} onClick={() => download(menu.files)}><Download size={14} />{t('下载')}</button>
      <button role="menuitem" disabled={menu.files.length !== 1} onClick={() => { const path = menu.files[0].path; setMenu(null); void clipboard.writeText(path).catch(report); }}><Copy size={14} />{t('复制路径')}</button>
      <button role="menuitem" disabled={busy || menu.files.length !== 1 || menu.files[0].fileType !== 'file' || Boolean(externalEditor)} onClick={() => void openInlineEditor(menu.files[0])}><Pencil size={14} />{t('内置编辑')}</button>
      <button role="menuitem" disabled={busy || menu.files.length !== 1 || menu.files[0].fileType !== 'file' || Boolean(externalEditor)} onClick={() => void openSystemEditor(menu.files[0])}><File size={14} />{t('系统编辑')}</button>
      <button role="menuitem" disabled={busy || menu.files.length !== 1} onClick={() => action('rename', menu.files)}><Pencil size={14} />{t('重命名')}</button>
      <button role="menuitem" disabled={busy} onClick={() => action('delete', menu.files)}><Trash2 size={14} />{t('删除')}</button>
      <button role="menuitem" disabled={busy || menu.files.length !== 1 || !['file', 'directory'].includes(menu.files[0].fileType)} onClick={() => void openPermissionDialog(menu.files[0])}><KeyRound size={14} />{t('更改权限')}</button>
      <button role="menuitem" disabled={menu.files.length !== 1} onClick={() => void inspect(menu.files[0])}><Info size={14} />{t('属性')}</button>
    </div>, document.querySelector('.app-shell') ?? document.body)}
    {permissionDialog && createPortal(<div className="modal-backdrop" onClick={(e) => e.stopPropagation()}><section className="dialog sftp-dialog permission-dialog" role="dialog" aria-modal="true" aria-labelledby="permission-dialog-title">
      <h2 id="permission-dialog-title">{t('更改权限')}</h2>
      <label className="permission-mode-field">{t('文件/文件夹权限(P)')}<input aria-label={t('八进制权限')} inputMode="numeric" maxLength={3} pattern="[0-7]{3}" value={permissionDialog.mode} onChange={(e) => setPermissionDialog({ ...permissionDialog, mode: e.target.value.replace(/[^0-7]/gu, '').slice(0, 3) })} /></label>
      <div className="permission-groups">{permissionGroups.map((group) => <fieldset key={group.label}><legend>{t(group.label)}</legend>{group.bits.map(({ label, bit }) => <label key={bit}><input type="checkbox" checked={parsePermissionText(permissionDialog.mode) !== null && (parsePermissionText(permissionDialog.mode)! & bit) !== 0} disabled={busy || parsePermissionText(permissionDialog.mode) === null} onChange={(e) => togglePermission(bit, e.target.checked)} />{t(label)}</label>)}</fieldset>)}</div>
      <label className="permission-recursive"><input type="checkbox" checked={permissionDialog.recursive} disabled={busy || permissionDialog.file.fileType !== 'directory'} onChange={(e) => setPermissionDialog({ ...permissionDialog, recursive: e.target.checked })} />{t('包括子目录')}</label>
      <p>{t('此命令仅在部分 Unix 主机中适用。')}</p>
      {error && <p className="sftp-error" role="alert">{t(error)}</p>}
      <div className="dialog-footer"><button type="button" className="secondary-button" disabled={busy} onClick={() => setPermissionDialog(null)}>{t('取消')}</button><button type="button" className="primary-button" disabled={busy || parsePermissionText(permissionDialog.mode) === null} onClick={() => void savePermissions()}>{t(busy ? '处理中…' : '确定')}</button></div>
    </section></div>, document.querySelector('.app-shell') ?? document.body)}
    {editor && createPortal(<div className="modal-backdrop sftp-editor-backdrop" onClick={(e) => e.stopPropagation()}><section className="dialog sftp-editor" role="dialog" aria-modal="true" aria-labelledby="sftp-editor-title">
      <header><div><h2 id="sftp-editor-title">{t('编辑')} · {editor.file.name}</h2><small>{editor.file.path}</small></div><button type="button" className="icon-button" aria-label={t('关闭编辑器')} onClick={() => editor.draft !== editor.original ? setConfirmDiscard('inline') : setEditor(null)}>×</button></header>
      <div className="sftp-editor-content"><EditorLineNumbers value={editor.draft} textareaRef={editorTextareaRef} />
      <textarea ref={editorTextareaRef} autoFocus aria-label={t('文件内容')} spellCheck={false} wrap="off" value={editor.draft} onChange={(e) => setEditor({ ...editor, draft: e.target.value })} onKeyDown={(e) => {
        if (e.key === 'Escape') { e.preventDefault(); if (editor.draft !== editor.original) setConfirmDiscard('inline'); else setEditor(null); }
        if (e.key === 'Tab') {
          e.preventDefault();
          const textarea = e.currentTarget;
          const next = indentSelection(editor.draft, textarea.selectionStart, textarea.selectionEnd, e.shiftKey);
          setEditor({ ...editor, draft: next.value });
          requestAnimationFrame(() => textarea.setSelectionRange(next.selectionStart, next.selectionEnd));
        }
      }} /></div>
      {editor.conflict && <div className="sftp-edit-conflict" role="alert"><p>{t('远程文件已被其他人修改。重新加载会丢弃当前草稿；覆盖会替换远程版本。')}</p><button type="button" disabled={busy} onClick={() => void reloadInline()}>{t('重新加载')}</button><button type="button" disabled={busy} onClick={() => void saveInline(true)}>{t('覆盖保存')}</button><button type="button" onClick={() => setEditor({ ...editor, conflict: false })}>{t('取消')}</button></div>}
      {error && <p className="sftp-error" role="alert">{t(error)}</p>}
      <footer className="dialog-footer"><span>{new TextEncoder().encode(serializedDraft(editor)).length.toLocaleString()} / 2,097,152 {t('字节')}</span><button type="button" className="secondary-button" disabled={busy} onClick={() => editor.draft !== editor.original ? setConfirmDiscard('inline') : setEditor(null)}>{t('取消')}</button><button type="button" className="primary-button" disabled={busy || editor.draft === editor.original || new TextEncoder().encode(serializedDraft(editor)).length > 2 * 1024 * 1024} onClick={() => void saveInline()}>{t(busy ? '保存中…' : '保存')}</button></footer>
    </section></div>, document.querySelector('.app-shell') ?? document.body)}
    {editNotice && createPortal(<div className="modal-backdrop" onClick={(e) => e.stopPropagation()}><section className="dialog sftp-dialog" role="dialog" aria-modal="true" aria-labelledby="edit-notice-title">
      <h2 id="edit-notice-title">{t('无法使用内置编辑器')}</h2><p>{editNotice.result.kind === 'tooLarge' ? t('文件超过内置编辑器的 2 MiB 限制。') : t('该文件不是 UTF-8 文本或包含二进制数据。')}</p><p>{t('可以使用系统默认编辑器打开，之后手动上传保存。')}</p>
      {error && <p className="sftp-error" role="alert">{t(error)}</p>}
      <div className="dialog-footer"><button type="button" className="secondary-button" onClick={() => setEditNotice(null)}>{t('取消')}</button><button type="button" className="primary-button" disabled={busy} onClick={() => void openSystemEditor(editNotice.file)}>{t('使用系统编辑器')}</button></div>
    </section></div>, document.querySelector('.app-shell') ?? document.body)}
    {externalEditor && createPortal(<div className="modal-backdrop" onClick={(e) => e.stopPropagation()}><section className="dialog sftp-dialog" role="dialog" aria-modal="true" aria-labelledby="external-editor-title">
      <h2 id="external-editor-title">{t('系统编辑')} · {externalEditor.file.name}</h2><p>{t('已在系统默认应用中打开本地副本。编辑并保存文件后，点击“上传保存”同步到服务器。')}</p><p className="external-edit-path" title={externalEditor.file.path}>{externalEditor.file.path}</p>
      {externalEditor.conflict && <div className="sftp-edit-conflict" role="alert"><p>{t('远程文件已被其他人修改。重新加载会重新打开最新版本；覆盖会替换远程版本。')}</p><button type="button" disabled={busy} onClick={() => void reloadExternal()}>{t('重新加载')}</button><button type="button" disabled={busy} onClick={() => void saveExternal(true)}>{t('覆盖保存')}</button><button type="button" onClick={() => setExternalEditor({ ...externalEditor, conflict: false })}>{t('取消')}</button></div>}
      {error && <p className="sftp-error" role="alert">{t(error)}</p>}
      <div className="dialog-footer"><button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirmDiscard('external')}>{t('放弃编辑')}</button><span className="dialog-spacer" /><button type="button" className="primary-button" disabled={busy} onClick={() => void saveExternal()}>{t(busy ? '上传中…' : '上传保存')}</button></div>
    </section></div>, document.querySelector('.app-shell') ?? document.body)}
    {confirmDiscard && createPortal(<div className="modal-backdrop sftp-discard-backdrop" onClick={(e) => e.stopPropagation()}><section className="dialog sftp-dialog" role="alertdialog" aria-modal="true" aria-labelledby="discard-edit-title"><h2 id="discard-edit-title">{t('放弃未保存的编辑？')}</h2><p>{t('本地编辑内容将被丢弃。')}</p><div className="dialog-footer"><button type="button" className="secondary-button" onClick={() => setConfirmDiscard(null)}>{t('继续编辑')}</button><button type="button" className="danger-button" disabled={busy} onClick={() => {
      if (confirmDiscard === 'external') void discardExternal();
      else { setEditor(null); setConfirmDiscard(null); }
    }}>{t('放弃')}</button></div></section></div>, document.querySelector('.app-shell') ?? document.body)}
    {dialog && createPortal(<div className="modal-backdrop" onClick={(e) => e.stopPropagation()}><form ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="sftp-dialog-title" className="dialog sftp-dialog" onSubmit={(e) => { e.preventDefault(); void submit(); }} onKeyDown={(e) => {
      if (e.key === 'Escape' && !busy) { e.preventDefault(); setDialog(null); }
      if (e.key === 'Tab') {
        const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)'));
        const next = e.shiftKey ? controls.at(-1) : controls[0];
        if ((e.shiftKey && document.activeElement === controls[0]) || (!e.shiftKey && document.activeElement === controls.at(-1))) { e.preventDefault(); next?.focus(); }
      }
    }}>
      <h2 id="sftp-dialog-title">{t({ mkdir: '新建目录', 'create-file': '新建文件', rename: '重命名', delete: '确认删除', upload: '确认上传', download: '确认下载' }[dialog.kind])}</h2>
      {dialog.kind === 'mkdir' || dialog.kind === 'create-file' || dialog.kind === 'rename' ? <label>{t('名称')}<input autoFocus required value={name} onChange={(e) => setName(e.target.value)} /></label> : dialog.kind === 'delete' ? <><p>{t('将删除 {count} 项，目录中的所有内容也会一并删除。操作无法撤销；符号链接仅删除链接本身。', { count: dialog.files.length })}</p><ul>{dialog.files.map((f) => <li key={f.path}>{f.path}</li>)}</ul></> : <><p>{t('同名文件会在传输时显示源文件和目标文件信息，供你选择处理方式。')}</p>{dialog.kind === 'upload' ? <><p>{t('上传 {count} 项到：', { count: dialog.localPaths.length })}{dialog.target}</p><ul>{dialog.localPaths.map((path) => <li key={path}>{path}</li>)}</ul></> : dialog.kind === 'download' && <><p>{t('下载到本地侧目录：')}</p><ul>{dialog.requests.map((request) => <li key={request.localPath}>{request.localPath}</li>)}</ul></>}</>}
      {error && <p className="sftp-error" role="alert">{t(error)}</p>}
      <div className="dialog-footer"><span className="dialog-spacer" /><button type="button" className="secondary-button" disabled={busy} onClick={() => setDialog(null)}>{t('取消')}</button><button className="primary-button" disabled={busy}>{t(busy ? '处理中…' : dialog.kind === 'delete' ? '删除' : dialog.kind === 'upload' ? '开始上传' : dialog.kind === 'download' ? '开始下载' : '确定')}</button></div>
    </form></div>, document.querySelector('.app-shell') ?? document.body)}
    {!dialog && <TransferConflicts />}
  </div>;
}
