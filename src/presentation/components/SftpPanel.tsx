import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Download, File, Folder, FolderPlus, Info, Link, Pencil, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import type { RemoteFile, TransferRequest } from '@/domain/entities/sftp';
import type { Server } from '@/domain/entities/server';
import { downloadRequests, parentPath } from '@/application/use-cases/sftp';
import { uploadActive } from '@/application/use-cases/upload';
import { errorMessage, isDesktop } from '@/infrastructure/api/ssh-api';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { sftp, useTransferStore } from '@/presentation/stores/transfer-store';
import { uploads, useLocalStore, useUploadStore } from '@/presentation/stores/upload-store';
import { LocalFileBrowser, localDragType } from './LocalFileBrowser';
import { UploadQueue } from './UploadQueue';
import { TransferConflicts } from './TransferConflicts';
import { formatBytes, formatPermissions } from './sftp-format';

type Dialog = { kind: 'mkdir' | 'rename' | 'delete'; files: RemoteFile[] } | { kind: 'upload'; localPaths: string[]; target: string } | { kind: 'download'; requests: TransferRequest[] };
const statusText = { queued: '排队中', running: '传输中', completed: '已完成', failed: '失败', cancelled: '已取消' };
const modified = (time: number | null) => time === null ? '—' : new Date(time * 1000).toLocaleString();
// Only the path is remembered; inactive browsers never keep a remote channel alive.
const sessionPaths = new Map<string, { path: string; initialPath?: string }>();

export function SftpPanel({ sessionId, servers, queueHeight, onQueueHeight }: { sessionId: string | null; servers: Server[]; queueHeight: number; onQueueHeight: (height: number) => void }) {
  const panelRef = useRef<HTMLDivElement>(null);
  const sessions = useSshStore((s) => s.sessions);
  const session = sessionId ? sessions[sessionId] : undefined;
  const server = servers.find((server) => server.id === session?.serverId);
  const initialRemotePath = server?.sftpRemotePath;
  const [browserId, setBrowserId] = useState<string | null>(null);
  const [path, setPath] = useState('');
  const [pathInput, setPathInput] = useState('');
  const [files, setFiles] = useState<RemoteFile[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [name, setName] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; files: RemoteFile[] } | null>(null);
  const [properties, setProperties] = useState<RemoteFile | null>(null);
  const [retry, setRetry] = useState(0);
  const requestVersion = useRef(0);
  const context = useRef<string | null>(null);
  const dialogRef = useRef<HTMLFormElement>(null);
  const alive = useRef(true);
  const transfers = useTransferStore((s) => s.transfers);
  const downloads = useTransferStore((s) => s.downloads);
  const localPath = useLocalStore((s) => s.listing?.path);
  const localLoading = useLocalStore((s) => s.loading);
  const batches = useUploadStore((s) => s.batches);
  const visibleTransfers = transfers.filter((transfer) => !transfer.uploadBatchId || !batches.some((batch) => batch.id === transfer.uploadBatchId));
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const isConnected = session?.status === 'connected';
  const chosen = files.filter((file) => selected.includes(file.path));
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!dialog) return;
    const previous = document.activeElement;
    dialogRef.current?.querySelector<HTMLElement>('input, button')?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [dialog]);
  useEffect(() => {
    context.current = null;
    setDialog(null); setMenu(null); setProperties(null); setFiles([]); setSelected([]); setBrowserId(null); setPath(''); setPathInput(''); setBusy(false); setError(null);
    requestVersion.current++;
    if (!isConnected || !sessionId) { setLoading(false); return; }
    const id = crypto.randomUUID();
    let disposed = false;
    setLoading(true); setError(null);
    void sftp.open(sessionId, id).then(async (initial) => {
      if (disposed) { void sftp.close(id).catch(() => undefined); return; }
      const remembered = sessionPaths.get(sessionId);
      const target = remembered?.initialPath === initialRemotePath ? remembered?.path ?? initialRemotePath : initialRemotePath;
      const { listing, notice } = await sftp.restoreDirectory(id, initial, target);
      if (disposed) { void sftp.close(id).catch(() => undefined); return; }
      sessionPaths.set(sessionId, { path: listing.path, initialPath: initialRemotePath }); setError(notice);
      context.current = id; setBrowserId(id); setPath(listing.path); setPathInput(listing.path); setFiles(listing.files);
    }).catch((e: unknown) => { if (!disposed) setError(errorMessage(e)); })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; context.current = null; requestVersion.current++; void sftp.close(id).catch(() => undefined); };
  }, [sessionId, isConnected, retry, initialRemotePath]);
  const navigate = useCallback(async (target: string) => {
    if (!browserId) return;
    const version = ++requestVersion.current;
    setLoading(true); setError(null); setMenu(null); setProperties(null);
    try {
      const listing = await sftp.list(browserId, target);
      if (version !== requestVersion.current || !alive.current) return;
      if (sessionId) sessionPaths.set(sessionId, { path: listing.path, initialPath: initialRemotePath });
      setFiles(listing.files); setPath(listing.path); setPathInput(listing.path); setSelected([]);
    } catch (e) { if (version === requestVersion.current && alive.current) setError(errorMessage(e)); }
    finally { if (version === requestVersion.current && alive.current) setLoading(false); }
  }, [browserId, sessionId, initialRemotePath]);
  // Refresh completed uploads, including transfers which finished while the drawer was closed.
  const completion = transfers.filter((t) => t.sessionId === sessionId && t.direction === 'upload' && t.status === 'completed').map((t) => t.transferId).sort().join(',') + batches.filter((b) => b.sessionId === sessionId).flatMap((b) => b.roots.map((r) => `${r.id}:${r.completedFiles}:${r.status === 'completed'}`)).join(',');
  const previousCompletion = useRef(completion);
  const refreshPath = useRef(path);
  refreshPath.current = path;
  useEffect(() => {
    const changed = previousCompletion.current !== completion;
    previousCompletion.current = completion;
    if (changed && browserId && refreshPath.current) void navigate(refreshPath.current);
  }, [completion, browserId, navigate]);
  const report = (e: unknown) => { if (alive.current) setError(errorMessage(e)); };
  const upload = (localPaths: string[], target = path) => {
    if (!sessionId || !isConnected || !browserId || !localPaths.length) return;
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
    if (!sessionId || !localPath || localLoading) return;
    setMenu(null); setError(null);
    try {
      setDialog({ kind: 'download', requests: downloadRequests(sessionId, localPath, items, false) });
    } catch (e) { report(e); }
  };
  const action = (kind: 'mkdir' | 'rename' | 'delete', items = chosen) => {
    setMenu(null); setName(kind === 'rename' ? items[0]?.name ?? '' : ''); setDialog({ kind, files: items });
  };
  const submit = async () => {
    if (!dialog || !browserId) return;
    setBusy(true); setError(null);
    try {
      if (dialog.kind === 'mkdir') await sftp.mkdir(browserId, path, name);
      else if (dialog.kind === 'rename') await sftp.rename(browserId, dialog.files[0].path, name);
      else if (dialog.kind === 'delete') await sftp.remove(browserId, dialog.files.map((f) => f.path));
      else if (dialog.kind === 'upload' && sessionId) useUploadStore.getState().update(await uploads.create({ sessionId, remoteDirectory: dialog.target, localPaths: dialog.localPaths, overwrite: false }));
      else if (dialog.kind === 'download') {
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
  const toggle = (path: string) => { setProperties(null); setSelected((current) => current.includes(path) ? current.filter((item) => item !== path) : [...current, path]); };
  const resizeQueue = (y: number) => {
    const box = panelRef.current?.getBoundingClientRect();
    if (box?.height) onQueueHeight(Math.max(15, Math.min(70, (box.bottom - y) / box.height * 100)));
  };
  return <div ref={panelRef} className="sftp-panel" onClick={() => menu && setMenu(null)}>
    <div className="sftp-browsers">
    <LocalFileBrowser serverId={server?.id ?? null} initialPath={server?.sftpLocalPath} canUpload={Boolean(browserId && isConnected && !busy && !loading)} onUpload={(paths) => void upload(paths)} />
    <div className={`sftp-browser ${dropTarget === path ? 'upload-drop-target' : ''}`} aria-label="远程文件"
      onDragOver={(event) => { if (event.dataTransfer.types.includes(localDragType) && browserId && !busy) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDropTarget(path); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget instanceof Node ? event.relatedTarget : null)) setDropTarget(null); }}
      onDrop={(event) => drop(event, path)}>
    <div className="sftp-session file-pane-heading"><span className={`status-dot ${isConnected ? 'connected' : ''}`} /><strong>远程 · {sessionId ? server?.name ?? 'SSH' : '未选择终端'}</strong><span className="sftp-session-status">{isConnected ? '已连接' : sessionId ? '未连接' : '—'}</span>{sessionId && <small title={sessionId}>{sessionId.slice(0, 8)}</small>}</div>
    {!isConnected ? <p className="sftp-empty">{!sessionId ? '请选择终端标签，文件面板将跟随当前终端。' : isDesktop() ? '当前终端的 SSH 未连接，请先连接或重连。' : 'SFTP 文件管理需要桌面版。'}</p> : <>
      <form className="sftp-path" onSubmit={(e) => { e.preventDefault(); if (!busy) void navigate(pathInput); }}>
        <button type="button" className="icon-button" title="上级目录" aria-label="上级目录" disabled={!browserId || busy || loading || path === '/'} onClick={() => void navigate(parentPath(path))}><ArrowUp size={15} /></button>
        <input aria-label="远程路径" value={pathInput} placeholder="/" onChange={(e) => setPathInput(e.target.value)} disabled={!browserId || busy} />
        <button type="button" className="icon-button" title="刷新" aria-label="刷新" disabled={!browserId || busy || loading} onClick={() => void navigate(path)}><RefreshCw size={14} className={loading ? 'sftp-spinning' : ''} /></button>
      </form>
      <div className="sftp-toolbar">
        <button className="icon-button" title="新建目录" aria-label="新建目录" disabled={!browserId || busy || loading} onClick={() => action('mkdir')}><FolderPlus size={15} /></button>
        <span className="toolbar-spacer" /><small>{files.length} 项</small>
        <button className="icon-button" title="下载选中文件到本地目录" aria-label="下载选中文件" disabled={!chosen.length || chosen.some((file) => file.fileType !== 'file') || !localPath || localLoading || busy || loading || !browserId} onClick={() => download(chosen)}><Download size={15} /></button>
        <button className="icon-button" title="重命名" aria-label="重命名" disabled={chosen.length !== 1 || busy} onClick={() => action('rename')}><Pencil size={14} /></button>
        <button className="icon-button" title="删除选中项" aria-label="删除选中项" disabled={!chosen.length || busy} onClick={() => action('delete')}><Trash2 size={14} /></button>
      </div>
      <div className="sftp-files" aria-busy={loading}>
        <table><thead><tr><th>名称</th><th>大小</th><th>权限</th></tr></thead><tbody>
          {files.map((file) => <tr key={file.path} className={`${selected.includes(file.path) ? 'selected' : ''} ${dropTarget === file.path ? 'upload-drop-target' : ''}`} aria-selected={selected.includes(file.path)}
            onDragOver={(event) => { if (file.fileType === 'directory' && event.dataTransfer.types.includes(localDragType) && browserId && !busy) { event.preventDefault(); event.stopPropagation(); setDropTarget(file.path); } }}
            onDrop={(event) => { if (file.fileType === 'directory') drop(event, file.path); }}
            onClick={() => toggle(file.path)}
            onDoubleClick={() => { if (!busy && !loading && (file.isDirectory || file.fileType === 'symlink')) void navigate(file.path); }}
            onContextMenu={(e) => { e.preventDefault(); const items = selected.includes(file.path) ? chosen : [file]; setSelected(items.map((f) => f.path)); setMenu({ x: Math.max(8, Math.min(e.clientX, window.innerWidth - 168)), y: Math.max(8, Math.min(e.clientY, window.innerHeight - 176)), files: items }); }}>
            <td title={`${file.name}\n修改时间：${modified(file.modifiedAt)}`}><div className="sftp-file-name"><input type="checkbox" aria-label={`选择 ${file.name}`} checked={selected.includes(file.path)} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onChange={() => toggle(file.path)} />
              {file.isDirectory ? <Folder size={15} /> : file.fileType === 'symlink' ? <Link size={14} /> : <File size={14} />}
              <button onClick={(e) => { e.stopPropagation(); toggle(file.path); }} onKeyDown={(e) => { if (e.key === 'Enter' && !busy && (file.isDirectory || file.fileType === 'symlink')) void navigate(file.path); }}>{file.name}</button></div></td>
            <td>{file.isDirectory ? '—' : formatBytes(file.size)}</td><td className="sftp-permissions">{formatPermissions(file)}</td>
          </tr>)}
        </tbody></table>
        {!files.length && <p className="sftp-empty">{loading ? '读取目录中…' : browserId ? '空目录' : 'SFTP 尚未连接'}</p>}
        {!browserId && !loading && <button className="secondary-button" onClick={() => setRetry((value) => value + 1)}>重试</button>}
      </div>
      {chosen.length === 1 && <button className="sftp-selection" title="文件属性" onClick={() => void inspect(chosen[0])}><Info size={13} /><span>{chosen[0].name} · {modified(chosen[0].modifiedAt)}</span></button>}
      {properties && <dl className="sftp-properties"><dt>路径</dt><dd>{properties.path}</dd><dt>类型</dt><dd>{{ file: '文件', directory: '目录', symlink: '符号链接', unknown: '特殊 / 未知' }[properties.fileType]}</dd><dt>大小</dt><dd>{formatBytes(properties.size)}</dd><dt>权限</dt><dd>{formatPermissions(properties)}</dd><dt>修改时间</dt><dd>{modified(properties.modifiedAt)}</dd></dl>}
    </>}
    {error && <p className="sftp-error" role="alert">{error}</p>}
    </div>
    </div>
    <div className="sftp-queue-resizer" role="separator" tabIndex={0} aria-label="调整传输队列高度" aria-orientation="horizontal" aria-valuemin={15} aria-valuemax={70} aria-valuenow={Math.round(queueHeight)}
      onPointerDown={(e) => { if (e.button !== 0) return; e.preventDefault(); e.currentTarget.focus(); e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resizeQueue(e.clientY); }}
      onPointerUp={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }}
      onKeyDown={(e) => { if (['ArrowUp', 'ArrowDown', 'Home'].includes(e.key)) { e.preventDefault(); e.stopPropagation(); onQueueHeight(e.key === 'Home' ? 35 : Math.max(15, Math.min(70, queueHeight + (e.key === 'ArrowUp' ? 5 : -5)))); } }} />
    <section className="sftp-transfers" style={{ flexBasis: `${queueHeight}%` }} aria-label="传输队列"><div className="sftp-queue-heading"><strong>传输队列</strong><small>{batches.flatMap((b) => b.roots).filter((r) => uploadActive(r.status)).length + visibleTransfers.filter((t) => t.status === 'queued' || t.status === 'running').length + downloads.filter((item) => item.status !== 'failed').length} 项进行中</small></div>
      {!transfers.length && !batches.length && !downloads.length && <p className="sftp-empty">暂无传输记录</p>}
      {downloads.map((item) => <div className="sftp-transfer" key={item.id}>
        <div className="sftp-transfer-title"><Download size={13} /><span title={item.request.localPath}>{item.request.remotePath.split('/').at(-1)}</span><small>{item.status === 'awaitingConfirmation' ? '待确认覆盖' : item.status === 'starting' ? '提交中' : '失败'}</small></div>
        <div className="sftp-transfer-detail"><span>{item.request.localPath}</span><span title={item.request.sessionId}>{sessions[item.request.sessionId] ? servers.find((server) => server.id === sessions[item.request.sessionId].serverId)?.name ?? 'SSH' : 'SSH'} · {item.request.sessionId.slice(0, 8)}</span></div>
        {item.error && <p className="sftp-error">{item.error}</p>}
        {item.status === 'failed' && <button className="secondary-button" onClick={() => useTransferStore.getState().skipDownload(item.id)}>移除</button>}
      </div>)}
      <UploadQueue servers={servers} />
      {visibleTransfers.map((t) => <div className={`sftp-transfer ${t.status}`} key={t.transferId}>
        <div className="sftp-transfer-title">{t.direction === 'upload' ? <Upload size={13} /> : <Download size={13} />}<span title={t.fileName}>{t.fileName}</span><small>{statusText[t.status]}</small>{(t.status === 'queued' || t.status === 'running') && <button className="icon-button" title="取消传输" aria-label={`取消传输 ${t.fileName}`} onClick={() => void sftp.cancel(t.transferId).catch(report)}><X size={13} /></button>}</div>
        <progress max={100} value={t.progress} aria-label={`${t.fileName} 传输进度`} />
        <div className="sftp-transfer-detail"><span>{formatBytes(t.transferredBytes)} / {formatBytes(t.totalBytes)}</span><span>{t.status === 'running' ? `${formatBytes(Math.round(t.speed))}/s` : servers.find((s) => s.id === t.serverId)?.name ?? 'SSH'}</span></div>
        {t.error && <p className="sftp-error">{t.error}</p>}
      </div>)}
    </section>
    {menu && createPortal(<div className="sftp-context" role="menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') setMenu(null); }}>
      <button role="menuitem" disabled={busy || localLoading || !localPath || menu.files.some((file) => file.fileType !== 'file')} onClick={() => download(menu.files)}><Download size={14} />下载</button>
      <button role="menuitem" disabled={busy || menu.files.length !== 1} onClick={() => action('rename', menu.files)}><Pencil size={14} />重命名</button>
      <button role="menuitem" disabled={busy} onClick={() => action('delete', menu.files)}><Trash2 size={14} />删除</button>
      <button role="menuitem" disabled={menu.files.length !== 1} onClick={() => void inspect(menu.files[0])}><Info size={14} />属性</button>
    </div>, document.querySelector('.app-shell') ?? document.body)}
    {dialog && createPortal(<div className="modal-backdrop" onClick={(e) => e.stopPropagation()}><form ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="sftp-dialog-title" className="dialog sftp-dialog" onSubmit={(e) => { e.preventDefault(); void submit(); }} onKeyDown={(e) => {
      if (e.key === 'Escape' && !busy) { e.preventDefault(); setDialog(null); }
      if (e.key === 'Tab') {
        const controls = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)'));
        const next = e.shiftKey ? controls.at(-1) : controls[0];
        if ((e.shiftKey && document.activeElement === controls[0]) || (!e.shiftKey && document.activeElement === controls.at(-1))) { e.preventDefault(); next?.focus(); }
      }
    }}>
      <h2 id="sftp-dialog-title">{{ mkdir: '新建目录', rename: '重命名', delete: '确认删除', upload: '确认上传', download: '确认下载' }[dialog.kind]}</h2>
      {dialog.kind === 'mkdir' || dialog.kind === 'rename' ? <label>名称<input autoFocus required value={name} onChange={(e) => setName(e.target.value)} /></label> : dialog.kind === 'delete' ? <><p>将删除 {dialog.files.length} 项，操作无法撤销。目录仅在为空时删除，符号链接仅删除链接本身。</p><ul>{dialog.files.map((f) => <li key={f.path}>{f.path}</li>)}</ul></> : <><p>同名文件会在传输时显示源文件和目标文件信息，供你选择处理方式。</p>{dialog.kind === 'upload' ? <><p>上传 {dialog.localPaths.length} 项到：{dialog.target}</p><ul>{dialog.localPaths.map((path) => <li key={path}>{path}</li>)}</ul></> : dialog.kind === 'download' && <><p>下载到本地侧目录：</p><ul>{dialog.requests.map((request) => <li key={request.localPath}>{request.localPath}</li>)}</ul></>}</>}
      {error && <p className="sftp-error" role="alert">{error}</p>}
      <div className="dialog-footer"><span className="dialog-spacer" /><button type="button" className="secondary-button" disabled={busy} onClick={() => setDialog(null)}>取消</button><button className="primary-button" disabled={busy}>{busy ? '处理中…' : dialog.kind === 'delete' ? '删除' : dialog.kind === 'upload' ? '开始上传' : dialog.kind === 'download' ? '开始下载' : '确定'}</button></div>
    </form></div>, document.querySelector('.app-shell') ?? document.body)}
    {!dialog && <TransferConflicts />}
  </div>;
}
