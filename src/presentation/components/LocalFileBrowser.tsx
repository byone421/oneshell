import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Copy, File, FilePlus, Folder, FolderPlus, Pencil, RefreshCw, Square, SquareCheck, Trash2, Upload } from 'lucide-react';
import { uploads, useLocalStore } from '@/presentation/stores/upload-store';
import type { LocalEntry } from '@/domain/entities/upload';
import { localSelection } from '@/application/use-cases/upload';
import { useTransferStore } from '@/presentation/stores/transfer-store';
import { formatBytes, formatFileType, formatModified } from './sftp-format';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { nextFileSort, sortFiles, type FileSortColumn } from './file-sort';
import { FileSortButton } from './FileSortButton';
import { DirectoryTabs } from './DirectoryTabs';
import type { DirectoryInitialPaths } from '@/presentation/stores/directory-store';
import { useI18n } from '@/presentation/i18n';
import { clipboard } from '@/presentation/clipboard';
export const localDragType = 'application/x-oneshell-local-paths';

type LocalAction =
  | { kind: 'create-file' | 'mkdir'; parent: string }
  | { kind: 'rename'; file: LocalEntry }
  | { kind: 'delete'; files: LocalEntry[] };

export function LocalFileBrowser({ sessionId, initialPaths, canUpload, onUpload, tabsLocked = false, onLockChange }: { onLockChange?: (locked: boolean) => void; sessionId: string | null; tabsLocked?: boolean; initialPaths?: DirectoryInitialPaths; canUpload: boolean; onUpload: (paths: string[]) => void }) {
  const { t } = useI18n();
  const { listing, selected, anchor, loading, error, open, load, refresh, select, id, tabs, patch, addTab, activateTab, closeTab, pathInput: input, sort } = useLocalStore();
  const setInput = (pathInput: string) => patch({ pathInput });
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (listRef.current) listRef.current.scrollTop = useLocalStore.getState().scrollTop; }, [id, listing]);
  const files = listing?.files ?? [];
  const sortedFiles = sortFiles(files, sort);
  const chosen = files.filter((file) => selected.includes(file.path));
  const allSelected = files.length > 0 && chosen.length === files.length;
  const selectAllLabel = t(allSelected ? '取消全选' : '全选');
  const changeSort = (column: FileSortColumn) => patch({ sort: nextFileSort(sort, column) });
  const [menu, setMenu] = useState<{ x: number; y: number; file: NonNullable<typeof listing>['files'][number] } | null>(null);
  const [dialog, setDialog] = useState<LocalAction | null>(null);
  const dialogRef = useRef<HTMLFormElement>(null);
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
    void open(sessionId, initialPaths).then(() => { if (sameContext) void refresh(); });
  }, [sessionId, initialPaths, open, refresh]);
  useEffect(() => { const close = () => setMenu(null); window.addEventListener('click', close); window.addEventListener('wheel', close, true); return () => { window.removeEventListener('click', close); window.removeEventListener('wheel', close, true); }; }, []);
  useEffect(() => {
    if (!dialog) return;
    const form = dialogRef.current;
    if (busy && dialog.kind === 'delete') form?.focus();
    else if (!busy) form?.querySelector<HTMLElement>('input, button')?.focus();
  }, [dialog, busy]);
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
  const openAction = (action: LocalAction) => {
    setMenu(null);
    setNotice(null);
    setName(action.kind === 'rename' ? action.file.name : '');
    setDialog(action);
  };
  const act = async () => {
    if (!dialog || busy) return;
    const original = useLocalStore.getState();
    setBusy(true); setNotice(null);
    let changedPaths: string[] = [];
    try {
      if (dialog.kind === 'delete') {
        const { removedCount, failure } = await uploads.localRemove(dialog.files.map((file) => file.path));
        changedPaths = dialog.files.slice(0, removedCount).map((file) => file.path);
        if (failure) {
          setDialog({ kind: 'delete', files: dialog.files.slice(removedCount) });
          throw failure.error;
        }
      } else if (dialog.kind === 'rename') {
        await uploads.localRename(dialog.file.path, name);
        changedPaths = [dialog.file.path];
      } else {
        await uploads.localCreate(dialog.parent, name, dialog.kind === 'mkdir');
      }
      setDialog(null);
    } catch (error) { setNotice(errorMessage(error)); }
    finally {
      const current = useLocalStore.getState();
      if (current.context === original.context && current.id === original.id && current.path === original.path) {
        const removed = new Set(changedPaths);
        if (removed.size) {
          select(current.selected.filter((path) => !removed.has(path)), current.anchor && !removed.has(current.anchor) ? current.anchor : null);
        }
        await refresh();
      }
      setBusy(false);
    }
  };
  const ownLock = busy || Boolean(dialog || editor || discard);
  useEffect(() => { onLockChange?.(ownLock); return () => onLockChange?.(false); }, [ownLock, onLockChange]);
  const locked = tabsLocked || ownLock;
  const toolbarDisabled = locked || loading;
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
    <div className="sftp-toolbar">
      <button className="icon-button" title={t('新建文件')} aria-label={t('新建文件')} disabled={toolbarDisabled || !listing}
        onClick={() => listing && openAction({ kind: 'create-file', parent: listing.path })}><FilePlus size={15} /></button>
      <button className="icon-button" title={t('新建目录')} aria-label={t('新建目录')} disabled={toolbarDisabled || !listing}
        onClick={() => listing && openAction({ kind: 'mkdir', parent: listing.path })}><FolderPlus size={15} /></button>
      <button className="icon-button" title={t('上传选中项')} aria-label={t('上传选中项')} disabled={toolbarDisabled || !canUpload || !chosen.length}
        onClick={() => onUpload(chosen.map((file) => file.path))}><Upload size={15} /></button>
      <button className="icon-button" title={t('重命名')} aria-label={t('重命名')} disabled={toolbarDisabled || chosen.length !== 1}
        onClick={() => openAction({ kind: 'rename', file: chosen[0] })}><Pencil size={14} /></button>
      <button className="icon-button" title={t('删除选中项')} aria-label={t('删除选中项')} disabled={toolbarDisabled || !chosen.length}
        onClick={() => openAction({ kind: 'delete', files: chosen })}><Trash2 size={14} /></button>
      <button className="icon-button" title={selectAllLabel} aria-label={selectAllLabel} disabled={toolbarDisabled || !files.length}
        onClick={() => select(allSelected ? [] : files.map((file) => file.path), allSelected ? null : anchor)}>
        {allSelected ? <SquareCheck size={15} aria-hidden="true" /> : <Square size={15} aria-hidden="true" />}
      </button>
      <small className="sftp-file-count">{t('{selected}项选中，总共{total}项', { selected: chosen.length, total: files.length })}</small>
    </div>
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
    {notice && !dialog && !editor && <p className="sftp-error" role="alert">{t(notice)}<button onClick={() => setNotice(null)}>{t('关闭')}</button></p>}
    {menu && !locked && createPortal(<div className="sftp-context local-context" role="menu" style={{ left: menu.x, top: menu.y }} onClick={(event) => event.stopPropagation()}>
      {menu.file.kind === 'directory' && <button role="menuitem" disabled={locked} onClick={() => newTab(menu.file.path)}><Folder size={14} />{t('在新页签打开')}</button>}
      <button role="menuitem" disabled={!canUpload || loading || busy} onClick={() => { setMenu(null); onUpload([menu.file.path]); }}><Upload size={14} />{t('上传')}</button>
      <button role="menuitem" onClick={() => { setMenu(null); void clipboard.writeText(menu.file.path).catch((error: unknown) => setNotice(errorMessage(error))); }}><Copy size={14} />{t('复制路径')}</button>
      <button role="menuitem" disabled={busy || menu.file.kind !== 'file'} onClick={() => void read(menu.file)}><Pencil size={14} />{t('内置编辑')}</button>
      <button role="menuitem" disabled={busy || menu.file.kind !== 'file'} onClick={() => { setMenu(null); void uploads.localOpen(menu.file.path).catch((error: unknown) => setNotice(errorMessage(error))); }}><File size={14} />{t('系统编辑')}</button>
      <button role="menuitem" disabled={busy} onClick={() => openAction({ kind: 'rename', file: menu.file })}><Pencil size={14} />{t('重命名')}</button>
      <button role="menuitem" disabled={busy} onClick={() => openAction({ kind: 'delete', files: [menu.file] })}><Trash2 size={14} />{t('删除')}</button>
      <button role="menuitem" disabled={busy || !listing || (menu.file.kind !== 'directory' && menu.file.kind !== 'file')} onClick={() => { setMenu(null); if (listing) void uploads.localOpen(menu.file.kind === 'directory' ? menu.file.path : listing.path).catch((error: unknown) => setNotice(errorMessage(error))); }}><Folder size={14} />{t('在文件管理器打开')}</button>
    </div>, document.body)}
    {dialog && createPortal(<div className="modal-backdrop" onClick={(event) => event.stopPropagation()}><form ref={dialogRef} tabIndex={-1} className="dialog sftp-dialog" role="dialog" aria-modal="true" aria-labelledby="local-action-title"
      onSubmit={(event) => { event.preventDefault(); void act(); }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) { event.preventDefault(); setDialog(null); }
        if (event.key !== 'Tab') return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)'));
        const boundary = event.shiftKey ? controls[0] : controls.at(-1);
        if (!boundary || document.activeElement === boundary) {
          event.preventDefault();
          (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
        }
      }}>
      <h2 id="local-action-title">{t({ 'create-file': '新建文件', mkdir: '新建目录', rename: '重命名', delete: '确认删除' }[dialog.kind])}</h2>
      {dialog.kind === 'delete' ? <>
        <p>{t('将删除 {count} 项，目录中的所有内容也会一并删除。操作无法撤销；符号链接仅删除链接本身。', { count: dialog.files.length })}</p>
        <ul>{dialog.files.map((file) => <li key={file.path}>{file.path}</li>)}</ul>
      </> : <label>{t('名称')}<input value={name} required readOnly={busy} onChange={(event) => setName(event.target.value)} /></label>}
      {notice && <p className="sftp-error" role="alert">{t(notice)}</p>}
      <div className="dialog-footer">
        <button type="button" className="secondary-button" disabled={busy} onClick={() => setDialog(null)}>{t('取消')}</button>
        <button className={dialog.kind === 'delete' ? 'danger-button' : 'primary-button'} disabled={busy}>{t(busy ? '处理中…' : dialog.kind === 'delete' ? '删除' : '确定')}</button>
      </div>
    </form></div>, document.body)}
    {editor && createPortal(<div className="modal-backdrop sftp-editor-backdrop" onClick={(event) => event.stopPropagation()}><section className="dialog sftp-editor" role="dialog" aria-modal="true" aria-labelledby="local-editor-title">
      <header><div><h2 id="local-editor-title">{t('编辑')} · {editor.name}</h2><small>{editor.path}</small></div><button type="button" className="icon-button" aria-label={t('关闭编辑器')} onClick={() => editor.draft !== editor.original ? setDiscard(true) : setEditor(null)}>×</button></header>
      <textarea autoFocus aria-label={t('文件内容')} spellCheck={false} value={editor.draft} onChange={(event) => setEditor({ ...editor, draft: event.target.value })} onKeyDown={(event) => { if (event.key === 'Escape') { if (editor.draft !== editor.original) setDiscard(true); else setEditor(null); } }} />
      {notice && <p className="sftp-error" role="alert">{t(notice)}</p>}<footer className="dialog-footer"><span>{editorBytes.toLocaleString()} / 2,097,152 {t('字节')}</span><button type="button" className="secondary-button" disabled={busy} onClick={() => editor.draft !== editor.original ? setDiscard(true) : setEditor(null)}>{t('取消')}</button><button type="button" className="primary-button" disabled={busy || editor.draft === editor.original || editorBytes > 2 * 1024 * 1024} onClick={() => void save()}>{t(busy ? '保存中…' : '保存')}</button></footer>
    </section></div>, document.body)}
    {discard && createPortal(<div className="modal-backdrop sftp-discard-backdrop"><section className="dialog sftp-dialog" role="alertdialog" aria-modal="true"><h2>{t('放弃未保存的编辑？')}</h2><p>{t('本地编辑内容将被丢弃。')}</p><div className="dialog-footer"><button className="secondary-button" onClick={() => setDiscard(false)}>{t('继续编辑')}</button><button className="danger-button" onClick={() => { setEditor(null); setDiscard(false); }}>{t('放弃')}</button></div></section></div>, document.body)}
  </section>;
}
