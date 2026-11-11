import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Copy, File, Folder, Pencil, RefreshCw, Trash2, Upload } from 'lucide-react';
import { uploads, useLocalStore } from '@/presentation/stores/upload-store';
import type { LocalEntry } from '@/domain/entities/upload';
import { localSelection } from '@/application/use-cases/upload';
import { useTransferStore } from '@/presentation/stores/transfer-store';
import { formatBytes, formatFileType, formatModified } from './sftp-format';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { nextFileSort, sortFiles, type FileSortColumn } from './file-sort';
import { FileSortButton } from './FileSortButton';
import { DirectoryTabs } from './DirectoryTabs';
import { useI18n } from '@/presentation/i18n';
export const localDragType = 'application/x-oneshell-local-paths';

export function LocalFileBrowser({ sessionId, initialPath, canUpload, onUpload, tabsLocked = false, onLockChange }: { onLockChange?: (locked: boolean) => void; sessionId: string | null; tabsLocked?: boolean; initialPath?: string; canUpload: boolean; onUpload: (paths: string[]) => void }) {
  const { t } = useI18n();
  const { listing, selected, anchor, loading, error, open, load, refresh, select, id, tabs, patch, addTab, activateTab, closeTab, pathInput: input, sort } = useLocalStore();
  const setInput = (pathInput: string) => patch({ pathInput });
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (listRef.current) listRef.current.scrollTop = useLocalStore.getState().scrollTop; }, [id, listing]);
  const sortedFiles = sortFiles(listing?.files ?? [], sort);
  const changeSort = (column: FileSortColumn) => patch({ sort: nextFileSort(sort, column) });
  const [menu, setMenu] = useState<{ x: number; y: number; file: NonNullable<typeof listing>['files'][number] } | null>(null);
  const [dialog, setDialog] = useState<{ kind: 'rename' | 'delete'; file: LocalEntry } | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<{ path: string; name: string; original: string; expected: string; draft: string; lineEnding: '\n' | '\r\n' } | null>(null);
  const [discard, setDiscard] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const completedDownloads = useTransferStore((s) => s.transfers.filter((transfer) => transfer.direction === 'download' && transfer.status === 'completed').map((transfer) => transfer.transferId).sort().join(','));
  const previousCompletion = useRef(completedDownloads);
  useEffect(() => {
    if (previousCompletion.current === completedDownloads || loading) return;
    previousCompletion.current = completedDownloads;
    void refresh();
  }, [completedDownloads, loading, refresh]);
  useEffect(() => {
    const sameContext = useLocalStore.getState().context === (sessionId ?? 'no-terminal');
    void open(sessionId, initialPath).then(() => { if (sameContext) void refresh(); });
  }, [sessionId, initialPath, open, refresh]);
  useEffect(() => { const close = () => setMenu(null); window.addEventListener('click', close); window.addEventListener('wheel', close, true); return () => { window.removeEventListener('click', close); window.removeEventListener('wheel', close, true); }; }, []);
  const read = async (file: NonNullable<typeof listing>['files'][number]) => {
    setMenu(null); setNotice(null); setBusy(true);
    try { const content = await uploads.localReadText(file.path); setEditor({ path: file.path, name: file.name, expected: content, original: content.replace(/\r\n/gu, '\n'), draft: content.replace(/\r\n/gu, '\n'), lineEnding: content.includes('\r\n') ? '\r\n' : '\n' }); }
    catch (error) { setNotice(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    if (!editor || busy) return;
    const content = editor.lineEnding === '\r\n' ? editor.draft.replace(/\r\n?/gu, '\n').replace(/\n/gu, '\r\n') : editor.draft.replace(/\r\n?/gu, '\n');
    if (new TextEncoder().encode(content).length > 2 * 1024 * 1024) return;
    setBusy(true); setNotice(null);
    try { await uploads.localWriteText(editor.path, content, editor.expected); setEditor(null); await refresh(); }
    catch (error) { setNotice(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const editorBytes = editor ? new TextEncoder().encode(editor.lineEnding === '\r\n' ? editor.draft.replace(/\r\n?/gu, '\n').replace(/\n/gu, '\r\n') : editor.draft.replace(/\r\n?/gu, '\n')).length : 0;
  const act = async () => {
    if (!dialog || busy) return;
    setBusy(true); setNotice(null);
    try {
      if (dialog.kind === 'rename') await uploads.localRename(dialog.file.path, name);
      else await uploads.localRemove(dialog.file.path);
      setDialog(null); setMenu(null); select(selected.filter((path) => path !== dialog.file.path), null); await refresh();
    } catch (error) { setNotice(errorMessage(error)); }
    finally { setBusy(false); }
  };
  const ownLock = busy || Boolean(dialog || editor || discard);
  useEffect(() => { onLockChange?.(ownLock); return () => onLockChange?.(false); }, [ownLock, onLockChange]);
  const locked = tabsLocked || ownLock;
  const newTab = (path?: string) => { if (!locked) { setMenu(null); addTab(path); } };
  return <section className="local-browser" aria-label={t('本地文件')}>
    <div className="file-pane-heading"><strong>{t('本地')}</strong>
      <DirectoryTabs label={t('本地')} tabs={tabs} activeId={id} disabled={locked} onSelect={(id) => { if (!locked) { setMenu(null); activateTab(id); } }} onAdd={() => newTab()} onClose={(id) => { if (!locked) { setMenu(null); closeTab(id); } }} />
    </div>
    <form className="sftp-path" onSubmit={(e) => { e.preventDefault(); if (input) void load(input); }}>
      <button className="icon-button" type="button" aria-label={t('本地上级目录')} disabled={!listing?.parent || loading} onClick={() => void load(listing?.parent ?? null)}><ArrowUp size={14} /></button>
      <input aria-label={t('本地路径')} value={input} onChange={(e) => setInput(e.target.value)} />
      <button className="icon-button" type="button" aria-label={t('刷新本地目录')} disabled={loading} onClick={() => void load(listing?.path ?? null)}><RefreshCw size={14} /></button>
    </form>
    <div className="sftp-toolbar"><button disabled={!canUpload || !selected.length || loading} onClick={() => onUpload(selected)}><Upload size={14} />{t('上传选中项')}</button><button disabled={loading || !listing?.files.length} onClick={() => select(listing?.files.map((file) => file.path) ?? [], anchor)}>{t('全选')}</button><small>{selected.length} {t('项选中')}</small></div>
    <div ref={listRef} onScroll={(event) => patch({ scrollTop: event.currentTarget.scrollTop })} className="local-file-list" role="listbox" aria-label={t('本地文件列表')} aria-multiselectable="true" aria-busy={loading} tabIndex={0}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); e.stopPropagation(); select(listing?.files.map((f) => f.path) ?? [], anchor); }
        if (e.key === 'Enter' && selected.length === 1) { const f = listing?.files.find((f) => f.path === selected[0]); if (f?.kind === 'directory') { e.preventDefault(); void load(f.path); } }
      }}>
      <div className="local-file-header" role="presentation">{([{ column: 'name', label: '名称' }, { column: 'size', label: '大小' }, { column: 'type', label: '类型' }, { column: 'modified', label: '修改时间' }] as const).map(({ column, label }) => <FileSortButton key={column} column={column} label={t(label)} sort={sort} onSort={changeSort} />)}</div>
      {sortedFiles.map((file) => <div key={file.path} role="option" aria-label={file.name} aria-selected={selected.includes(file.path)} className={`local-file-row ${selected.includes(file.path) ? 'selected' : ''}`} title={`${file.path}${file.kind === 'file' ? ` · ${file.size} B` : ''}`} draggable
        onMouseDown={(e) => e.currentTarget.parentElement?.focus({ preventScroll: true })}
        onClick={(e) => select(localSelection(sortedFiles, selected, anchor, file.path, e.ctrlKey || e.metaKey, e.shiftKey), e.shiftKey ? anchor : file.path)}
        onDoubleClick={() => { if (file.kind === 'directory') void load(file.path); }}
        onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); select([file.path], file.path); setMenu({ x: Math.max(8, Math.min(event.clientX, window.innerWidth - 180)), y: Math.max(8, Math.min(event.clientY, window.innerHeight - 300)), file }); }}
        onDragStart={(e) => { const paths = selected.includes(file.path) ? selected : [file.path]; select(paths, file.path); e.dataTransfer.setData(localDragType, JSON.stringify(paths)); e.dataTransfer.effectAllowed = 'copy'; }}>
        <div className="sftp-file-name"><input type="checkbox" aria-label={`选择本地 ${file.name}`} checked={selected.includes(file.path)} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onChange={() => select(localSelection(sortedFiles, selected, anchor, file.path, false, false), file.path)} />
        {file.kind === 'directory' ? <Folder size={15} /> : <File size={15} />}<span>{file.name}</span></div>
        <span>{file.kind === 'directory' ? '—' : formatBytes(file.size)}</span><span>{formatFileType(file.kind)}</span><span>{formatModified(file.modifiedAt)}</span>
      </div>)}
      {(!listing?.files.length || loading) && <p className="sftp-empty">{t(loading ? '读取本地目录中…' : '空目录')}</p>}
    </div>
    {error && <p className="sftp-error" role="alert">{t(error)}<button onClick={() => void load(listing?.path ?? null)}>{t('重试')}</button></p>}
    {notice && <p className="sftp-error" role="alert">{t(notice)}<button onClick={() => setNotice(null)}>{t('关闭')}</button></p>}
    {menu && !locked && createPortal(<div className="sftp-context local-context" role="menu" style={{ left: menu.x, top: menu.y }} onClick={(event) => event.stopPropagation()}>
      {menu.file.kind === 'directory' && <button role="menuitem" disabled={locked} onClick={() => newTab(menu.file.path)}><Folder size={14} />{t('在新页签打开')}</button>}
      <button role="menuitem" disabled={!canUpload || loading || busy} onClick={() => { setMenu(null); onUpload([menu.file.path]); }}><Upload size={14} />{t('上传')}</button>
      <button role="menuitem" onClick={() => { setMenu(null); void navigator.clipboard.writeText(menu.file.path).catch((error: unknown) => setNotice(errorMessage(error))); }}><Copy size={14} />{t('复制路径')}</button>
      <button role="menuitem" disabled={busy || menu.file.kind !== 'file'} onClick={() => void read(menu.file)}><Pencil size={14} />{t('内置编辑')}</button>
      <button role="menuitem" disabled={busy || menu.file.kind !== 'file'} onClick={() => { setMenu(null); void uploads.localOpen(menu.file.path).catch((error: unknown) => setNotice(errorMessage(error))); }}><File size={14} />{t('系统编辑')}</button>
      <button role="menuitem" disabled={busy} onClick={() => { setName(menu.file.name); setDialog({ kind: 'rename', file: menu.file }); setMenu(null); }}><Pencil size={14} />{t('重命名')}</button>
      <button role="menuitem" disabled={busy} onClick={() => { setDialog({ kind: 'delete', file: menu.file }); setMenu(null); }}><Trash2 size={14} />{t('删除')}</button>
      <button role="menuitem" disabled={busy || !listing || (menu.file.kind !== 'directory' && menu.file.kind !== 'file')} onClick={() => { setMenu(null); if (listing) void uploads.localOpen(menu.file.kind === 'directory' ? menu.file.path : listing.path).catch((error: unknown) => setNotice(errorMessage(error))); }}><Folder size={14} />{t('在文件管理器打开')}</button>
    </div>, document.body)}
    {dialog && createPortal(<div className="modal-backdrop" onClick={(event) => event.stopPropagation()}><form className="dialog sftp-dialog" role="dialog" aria-modal="true" onSubmit={(event) => { event.preventDefault(); void act(); }}>
      <h2>{t(dialog.kind === 'rename' ? '重命名' : '确认删除')}</h2>{dialog.kind === 'rename' ? <label>{t('名称')}<input autoFocus value={name} required onChange={(event) => setName(event.target.value)} /></label> : <p>{t('将删除')} “{dialog.file.name}”{dialog.file.kind === 'directory' ? t('及其所有内容') : ''}{t('。此操作无法撤销。')}</p>}
      {notice && <p className="sftp-error" role="alert">{t(notice)}</p>}<div className="dialog-footer"><button type="button" className="secondary-button" disabled={busy} onClick={() => setDialog(null)}>{t('取消')}</button><button className={dialog.kind === 'delete' ? 'danger-button' : 'primary-button'} disabled={busy}>{t(busy ? '处理中…' : dialog.kind === 'delete' ? '删除' : '确定')}</button></div>
    </form></div>, document.body)}
    {editor && createPortal(<div className="modal-backdrop sftp-editor-backdrop" onClick={(event) => event.stopPropagation()}><section className="dialog sftp-editor" role="dialog" aria-modal="true" aria-labelledby="local-editor-title">
      <header><div><h2 id="local-editor-title">{t('编辑')} · {editor.name}</h2><small>{editor.path}</small></div><button type="button" className="icon-button" aria-label={t('关闭编辑器')} onClick={() => editor.draft !== editor.original ? setDiscard(true) : setEditor(null)}>×</button></header>
      <textarea autoFocus aria-label={t('文件内容')} spellCheck={false} value={editor.draft} onChange={(event) => setEditor({ ...editor, draft: event.target.value })} onKeyDown={(event) => { if (event.key === 'Escape') { if (editor.draft !== editor.original) setDiscard(true); else setEditor(null); } }} />
      {notice && <p className="sftp-error" role="alert">{t(notice)}</p>}<footer className="dialog-footer"><span>{editorBytes.toLocaleString()} / 2,097,152 {t('字节')}</span><button type="button" className="secondary-button" disabled={busy} onClick={() => editor.draft !== editor.original ? setDiscard(true) : setEditor(null)}>{t('取消')}</button><button type="button" className="primary-button" disabled={busy || editor.draft === editor.original || editorBytes > 2 * 1024 * 1024} onClick={() => void save()}>{t(busy ? '保存中…' : '保存')}</button></footer>
    </section></div>, document.body)}
    {discard && createPortal(<div className="modal-backdrop sftp-discard-backdrop"><section className="dialog sftp-dialog" role="alertdialog" aria-modal="true"><h2>{t('放弃未保存的编辑？')}</h2><p>{t('本地编辑内容将被丢弃。')}</p><div className="dialog-footer"><button className="secondary-button" onClick={() => setDiscard(false)}>{t('继续编辑')}</button><button className="danger-button" onClick={() => { setEditor(null); setDiscard(false); }}>{t('放弃')}</button></div></section></div>, document.body)}
  </section>;
}
