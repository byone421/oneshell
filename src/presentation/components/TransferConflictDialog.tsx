import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { File, FileWarning, X } from 'lucide-react';
import type { ConflictAction, ConflictResolution, Direction, RemoteFile } from '@/domain/entities/sftp';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { formatBytes } from './sftp-format';
import { useI18n } from '@/presentation/i18n';

export function TransferConflictDialog({ direction, source, target, sourcePath, targetPath, onResolve, onCancel }: {
  direction: Direction; source?: RemoteFile | null; target?: RemoteFile | null; sourcePath: string; targetPath: string;
  onResolve: (resolution: ConflictResolution) => Promise<void>; onCancel: () => void | Promise<void>;
}) {
  const { t, language } = useI18n();
  const directory = source?.fileType === 'directory' || target?.fileType === 'directory';
  const [action, setAction] = useState<ConflictAction>(directory ? 'rename' : 'overwrite');
  const [applyAll, setApplyAll] = useState(false);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const title = `${t(direction === 'upload' ? '上传' : '下载')}${t('文件已存在')}`;
  const cancel = () => { if (busy) return; setBusy(true); setError(null); void Promise.resolve().then(onCancel).catch((e: unknown) => setError(errorMessage(e))).finally(() => setBusy(false)); };
  useEffect(() => {
    const previous = document.activeElement;
    form.current?.querySelector<HTMLSelectElement>('select')?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  const info = (label: string, file: RemoteFile | null | undefined, path: string) => <section className="conflict-file">
    <File size={26} aria-hidden="true" /><div><strong>{t(label)}</strong><p title={path}>{path}</p><small>{file ? `${t(file.fileType === 'directory' ? '文件夹' : '文件')} · ${file.modifiedAt === null ? t('修改时间未知') : new Date(file.modifiedAt * 1000).toLocaleString(language)}` : t('暂时无法读取文件信息')}</small></div>
  </section>;
  return createPortal(<div className="modal-backdrop" onClick={(event) => event.stopPropagation()}><form ref={form} className="dialog transfer-conflict-dialog" role="dialog" aria-modal="true" aria-label={title}
    onSubmit={(event) => { event.preventDefault(); if (busy) return; setBusy(true); setError(null); void onResolve({ action, applyAll, newName: newName || undefined }).catch((e: unknown) => setError(errorMessage(e))).finally(() => setBusy(false)); }}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && !busy) { event.preventDefault(); cancel(); }
      if (event.key === 'Tab') {
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input:not(:disabled), select:not(:disabled), button:not(:disabled)'));
        if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
      }
    }}>
    <div className="dialog-heading"><h2>{title}</h2><button type="button" className="icon-button" aria-label={t('关闭并取消本批次')} disabled={busy} onClick={cancel}><X size={16} /></button></div>
    <div className="conflict-intro"><FileWarning size={30} aria-hidden="true" /><p>{t('目标文件夹已包含同名项目。')}<br />{t('请选择要执行的操作。')}</p></div>
    <p className="conflict-name">{t('名称')}<strong>{targetPath.split(/[/\\]/u).at(-1)}</strong></p>
    {info('目标', target, targetPath)}{info('源', source, sourcePath)}
    <div className="conflict-actions"><label>{t('操作')}<select aria-label={t('冲突操作')} value={action} disabled={busy} onChange={(event) => setAction(event.target.value as ConflictAction)}>
      {!directory && <option value="overwrite">{t('覆盖')}</option>}<option value="skip">{t('跳过')}</option>{!directory && <option value="resume">{t('继续')}{t(direction === 'upload' ? '上传' : '下载')}</option>}<option value="rename">{t('重命名')}</option>
    </select></label><label className="checkbox-field"><input type="checkbox" checked={applyAll} disabled={busy} onChange={(event) => setApplyAll(event.target.checked)} />{t('全部应用')}</label></div>
    {action === 'rename' && !applyAll && <label className="conflict-rename">{t('新文件名')}<input aria-label={t('新文件名')} value={newName} disabled={busy} onChange={(event) => setNewName(event.target.value)} placeholder={t('留空自动生成未使用的名称')} /></label>}
    <p className="form-note">{t(action === 'resume' ? '读取已有内容进行校验，再从断点追加；内容不一致时保留原文件。中断时保留已续传的部分。' : action === 'rename' ? '保留已有文件；全部应用时自动为每个文件生成新名称。' : action === 'skip' ? '保留目标文件，继续处理其他项目。' : '用源文件替换目标文件。')}{applyAll && ` ${t('此选择仅应用到当前传输批次。')}`}</p>
    {error && <p className="sftp-error" role="alert">{t(error)}</p>}
    <div className="dialog-footer"><span className="dialog-spacer" /><button className="secondary-button" type="button" disabled={busy} onClick={cancel}>{t('取消本批次')}</button><button className="primary-button" disabled={busy}>{t(busy ? '处理中…' : '确定')}</button></div>
  </form></div>, document.querySelector('.app-shell') ?? document.body);
}
