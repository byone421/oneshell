import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, File, Folder, X } from 'lucide-react';
import type { UploadBatch, UploadPage, UploadRoot, UploadStatus } from '@/domain/entities/upload';
import { uploadActive } from '@/application/use-cases/upload';
import { uploads, useUploadStore } from '@/presentation/stores/upload-store';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import type { Server } from '@/domain/entities/server';
import { formatBytes } from './sftp-format';

export const uploadStatusText: Record<UploadStatus, string> = { scanning: '扫描中', preparing: '准备目录', pending: '待提交', queued: '排队中', running: '传输中', awaitingConfirmation: '待确认覆盖', completed: '已完成', failed: '失败', cancelled: '已取消', skipped: '已跳过' };
export function UploadQueue({ servers }: { servers: Server[] }) {
  const batches = useUploadStore((s) => s.batches);
  const sessions = useSshStore((s) => s.sessions);
  return <>{batches.map((batch) => <div className="upload-batch" key={batch.id} data-batch-id={batch.id}>
    <div className="upload-batch-heading" title={batch.remoteDirectory}>{servers.find((server) => server.id === sessions[batch.sessionId]?.serverId)?.name ?? batch.sessionId} · {batch.remoteDirectory}</div>
    {batch.roots.map((root) => <UploadRootRow key={root.id} batch={batch} root={root} />)}
  </div>)}</>;
}
function UploadRootRow({ batch, root }: { batch: UploadBatch; root: UploadRoot }) {
  const [expanded, setExpanded] = useState(false);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<UploadPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    let alive = true;
    void uploads.items(batch.id, root.id, offset).then((page) => { if (alive) { setPage(page); setError(null); } }).catch((e: unknown) => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; };
  }, [batch.id, batch.revision, root.id, offset, expanded]);
  const action = async (run: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await run(); setConfirm(false); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return <div className={`sftp-transfer upload-root ${root.status}`} data-root-id={root.id}>
    <div className="sftp-transfer-title">
      <button className="upload-expand" aria-label={`${expanded ? '收起' : '展开'} ${root.name}`} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}{root.isDirectory ? <Folder size={13} /> : <File size={13} />}</button>
      <span title={root.name}>{root.name}</span><small>{uploadStatusText[root.status]}</small>
      {uploadActive(root.status) && <button className="icon-button" disabled={busy} aria-label={`取消上传 ${root.name}`} onClick={() => void action(() => uploads.cancel(batch.id, root.id))}><X size={13} /></button>}
    </div>
    <progress max={100} value={root.progress ?? undefined} aria-label={`${root.name} 整体进度`} />
    <div className="sftp-transfer-detail"><span>{formatBytes(root.transferredBytes)} / {formatBytes(root.totalBytes)}{root.progress !== null && ` · ${root.progress.toFixed(0)}%`}</span><span>{formatBytes(Math.round(root.speed))}/s</span></div>
    <div className="upload-counts">{root.completedFiles}/{root.totalFiles} 个文件完成{root.failedFiles > 0 && ` · ${root.failedFiles} 失败`}{root.skippedFiles > 0 && ` · ${root.skippedFiles} 跳过`}{root.cancelledFiles > 0 && ` · ${root.cancelledFiles} 取消`}</div>
    {root.error && <p className="sftp-error">{root.error}</p>}
    {root.conflicts > 0 && <div className="upload-conflicts">
      <button className="secondary-button" onClick={() => setConfirm(!confirm)}>处理 {root.conflicts} 个同名文件</button>
      {confirm && <div role="group" aria-label={`确认 ${root.name} 的同名文件`}><p>目标连接：{batch.sessionId}<br />目标目录：{batch.remoteDirectory}。覆盖仅应用到此任务。</p>
        <button disabled={busy} onClick={() => void action(() => uploads.decide(batch.id, root.id, 'overwrite'))}>确认覆盖</button>
        <button disabled={busy} onClick={() => void action(() => uploads.decide(batch.id, root.id, 'skip'))}>跳过同名文件</button>
        <button disabled={busy} onClick={() => void action(() => uploads.decide(batch.id, null, 'cancel'))}>取消整个批次</button>
      </div>}
    </div>}
    {expanded && <div className="upload-items" aria-label={`${root.name} 文件明细`}>
      {page?.items.map((item) => <div className="upload-item" key={item.id}>
        <div className="sftp-transfer-title"><span title={item.remotePath}>{item.relativePath}</span><small>{uploadStatusText[item.status]}</small>{uploadActive(item.status) && <button className="icon-button" aria-label={`取消文件 ${item.relativePath}`} onClick={() => void action(() => uploads.cancel(batch.id, root.id, item.id))}><X size={12} /></button>}</div>
        <progress max={100} value={item.totalBytes > 0 ? item.transferredBytes / item.totalBytes * 100 : item.status === 'completed' ? 100 : 0} aria-label={`${item.relativePath} 文件进度`} />
        <div className="sftp-transfer-detail">{formatBytes(item.transferredBytes)} / {formatBytes(item.totalBytes)}</div>
        {item.error && <p className="sftp-error">{item.error}</p>}
      </div>)}
      <div className="upload-pagination"><button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 100))}>上一页</button><span>{offset + (page?.items.length ? 1 : 0)}–{offset + (page?.items.length ?? 0)} / {page?.total ?? 0}</span><button disabled={!page || offset + 100 >= page.total} onClick={() => setOffset(offset + 100)}>下一页</button></div>
    </div>}
    {error && <p className="sftp-error" role="alert">{error}</p>}
  </div>;
}
