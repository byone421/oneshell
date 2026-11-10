import { useEffect, useState } from 'react';
import type { UploadItem } from '@/domain/entities/upload';
import { useTransferStore } from '@/presentation/stores/transfer-store';
import { uploads, useUploadStore } from '@/presentation/stores/upload-store';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { TransferConflictDialog } from './TransferConflictDialog';

type UploadConflict = { batchId: string; rootId: string; item: UploadItem };

export function TransferConflicts() {
  const downloads = useTransferStore((s) => s.downloads);
  const batches = useUploadStore((s) => s.batches);
  const download = downloads.find((item) => item.status === 'awaitingConfirmation');
  const [current, setCurrent] = useState<UploadConflict | null>(null);
  const [resolving, setResolving] = useState<UploadConflict | null>(null);
  const batch = batches.find((batch) => batch.id === current?.batchId && batch.roots.some((root) => root.id === current.rootId && root.conflicts > 0))
    ?? batches.find((batch) => batch.roots.some((root) => root.conflicts > 0));
  const root = batch?.roots.find((root) => root.id === current?.rootId && root.conflicts > 0)
    ?? batch?.roots.find((root) => root.conflicts > 0);
  const item = current?.batchId === batch?.id && current?.rootId === root?.id ? current?.item : null;
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    setError(null);
    if (!batch || !root || download || resolving) return;
    void (async () => {
      for (let offset = 0; ; offset += 100) {
        const page = await uploads.items(batch.id, root.id, offset);
        if (!alive) return;
        const conflict = page.items.find((item) => item.status === 'awaitingConfirmation');
        if (conflict) { setCurrent({ batchId: batch.id, rootId: root.id, item: conflict }); return; }
        if (offset + 100 >= page.total) { setCurrent(null); return; }
      }
    })().catch((e: unknown) => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; };
  }, [batch?.id, batch?.revision, root?.id, download?.id, retry, resolving]);
  if (download && !resolving) return <TransferConflictDialog key={download.id} direction="download" source={download.inspection?.source} target={download.inspection?.target} sourcePath={download.request.remotePath} targetPath={download.request.localPath}
    onResolve={(resolution) => useTransferStore.getState().resolveDownload(download.id, resolution)} onCancel={() => download.batchId ? useTransferStore.getState().cancelDownloads(download.batchId) : useTransferStore.getState().skipDownload(download.id)} />;
  const upload = resolving ?? (batch && root && item ? { batchId: batch.id, rootId: root.id, item } : null);
  if (upload) return <TransferConflictDialog key={upload.item.id} direction="upload" source={upload.item.source} target={upload.item.target} sourcePath={upload.item.source?.path ?? upload.item.relativePath} targetPath={upload.item.remotePath}
    onResolve={async (resolution) => {
      setResolving(upload);
      try { await uploads.resolve(upload.batchId, { ...resolution, rootId: upload.rootId, itemId: upload.item.id }); setCurrent(null); }
      finally { setResolving(null); setRetry((value) => value + 1); }
    }}
    onCancel={async () => {
      setResolving(upload);
      try { await uploads.cancel(upload.batchId); setCurrent(null); }
      finally { setResolving(null); setRetry((value) => value + 1); }
    }} />;
  return error ? <p className="sftp-error" role="alert">{error}<button onClick={() => setRetry((value) => value + 1)}>重试冲突处理</button></p> : null;
}
