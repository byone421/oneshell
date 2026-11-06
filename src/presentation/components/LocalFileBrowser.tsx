import { useEffect, useRef, useState } from 'react';
import { ArrowUp, File, Folder, RefreshCw, Upload } from 'lucide-react';
import { useLocalStore } from '@/presentation/stores/upload-store';
import { localSelection } from '@/application/use-cases/upload';
import { useTransferStore } from '@/presentation/stores/transfer-store';
export const localDragType = 'application/x-oneshell-local-paths';

export function LocalFileBrowser({ serverId, initialPath, canUpload, onUpload }: { serverId: string | null; initialPath?: string; canUpload: boolean; onUpload: (paths: string[]) => void }) {
  const { listing, selected, anchor, loading, error, open, load, refresh, select } = useLocalStore();
  const [input, setInput] = useState(listing?.path ?? '');
  const completedDownloads = useTransferStore((s) => s.transfers.filter((transfer) => transfer.direction === 'download' && transfer.status === 'completed').map((transfer) => transfer.transferId).sort().join(','));
  const previousCompletion = useRef(completedDownloads);
  useEffect(() => {
    if (previousCompletion.current === completedDownloads || loading) return;
    previousCompletion.current = completedDownloads;
    void refresh();
  }, [completedDownloads, loading, refresh]);
  useEffect(() => { void open(serverId, initialPath); }, [serverId, initialPath, open]);
  useEffect(() => { if (listing) setInput(listing.path); }, [listing]);
  return <section className="local-browser" aria-label="本地文件">
    <div className="file-pane-heading"><strong>本地</strong><select aria-label="本地位置" value="" onChange={(e) => { if (e.target.value) void load(e.target.value); }}><option value="">位置…</option>{listing?.roots.map((root) => <option key={root} value={root}>{root}</option>)}</select></div>
    <form className="sftp-path" onSubmit={(e) => { e.preventDefault(); if (input) void load(input); }}>
      <button className="icon-button" type="button" aria-label="本地上级目录" disabled={!listing?.parent || loading} onClick={() => void load(listing?.parent ?? null)}><ArrowUp size={14} /></button>
      <input aria-label="本地路径" value={input} onChange={(e) => setInput(e.target.value)} />
      <button className="icon-button" type="button" aria-label="刷新本地目录" disabled={loading} onClick={() => void load(listing?.path ?? null)}><RefreshCw size={14} /></button>
    </form>
    <div className="sftp-toolbar"><button disabled={!canUpload || !selected.length || loading} onClick={() => onUpload(selected)}><Upload size={14} />上传选中项</button><button disabled={loading || !listing?.files.length} onClick={() => select(listing?.files.map((file) => file.path) ?? [], anchor)}>全选</button><small>{selected.length} 项选中</small></div>
    <div className="local-file-list" role="listbox" aria-label="本地文件列表" aria-multiselectable="true" aria-busy={loading} tabIndex={0}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); e.stopPropagation(); select(listing?.files.map((f) => f.path) ?? [], anchor); }
        if (e.key === 'Enter' && selected.length === 1) { const f = listing?.files.find((f) => f.path === selected[0]); if (f?.kind === 'directory') { e.preventDefault(); void load(f.path); } }
      }}>
      {listing?.files.map((file) => <div key={file.path} role="option" aria-label={file.name} aria-selected={selected.includes(file.path)} className={`local-file-row ${selected.includes(file.path) ? 'selected' : ''}`} title={`${file.path}${file.kind === 'file' ? ` · ${file.size} B` : ''}`} draggable
        onMouseDown={(e) => e.currentTarget.parentElement?.focus()}
        onClick={(e) => select(localSelection(listing.files, selected, anchor, file.path, e.ctrlKey || e.metaKey, e.shiftKey), e.shiftKey ? anchor : file.path)}
        onDoubleClick={() => { if (file.kind === 'directory') void load(file.path); }}
        onDragStart={(e) => { const paths = selected.includes(file.path) ? selected : [file.path]; select(paths, file.path); e.dataTransfer.setData(localDragType, JSON.stringify(paths)); e.dataTransfer.effectAllowed = 'copy'; }}>
        <input type="checkbox" aria-label={`选择本地 ${file.name}`} checked={selected.includes(file.path)} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onChange={() => select(localSelection(listing.files, selected, anchor, file.path, false, false), file.path)} />
        {file.kind === 'directory' ? <Folder size={15} /> : <File size={15} />}<span>{file.name}</span>{file.kind === 'symlink' && <small>链接</small>}
      </div>)}
      {(!listing?.files.length || loading) && <p className="sftp-empty">{loading ? '读取本地目录中…' : '空目录'}</p>}
    </div>
    {error && <p className="sftp-error" role="alert">{error}<button onClick={() => void load(listing?.path ?? null)}>重试</button></p>}
  </section>;
}
