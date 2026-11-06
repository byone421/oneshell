import { useEffect, useState } from 'react';
import type { UploadItem } from '@/domain/entities/upload';
import { useTransferStore } from '@/presentation/stores/transfer-store';
import { uploads, useUploadStore } from '@/presentation/stores/upload-store';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { TransferConflictDialog } from './TransferConflictDialog';

export function TransferConflicts() {
  const downloads = useTransferStore((s) => s.downloads);
  const batches = useUploadStore((s) => s.batches);
  const download = downloads.find((item) => item.status === 'awaitingConfirmation');
  const batch = batches.find((batch) => batch.roots.some((root) => root.conflicts > 0));
  const root = batch?.roots.find((root) => root.conflicts > 0);
  const [current, setCurrent] = useState<{ batchId: string; rootId: string; item: UploadItem } | null>(null);
  const item = current?.batchId === batch?.id && current?.rootId === root?.id ? current?.item : null;
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    setError(null);
    if (!batch || !root || download) return;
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
  }, [batch?.id, batch?.revision, root?.id, download?.id, retry]);
  if (download) return <TransferConflictDialog key={download.id} direction="download" source={download.inspection?.source} target={download.inspection?.target} sourcePath={download.request.remotePath} targetPath={download.request.localPath}
    onResolve={(resolution) => useTransferStore.getState().resolveDownload(download.id, resolution)} onCancel={() => download.batchId ? useTransferStore.getState().cancelDownloads(download.batchId) : useTransferStore.getState().skipDownload(download.id)} />;
  if (batch && root && item) return <TransferConflictDialog key={item.id} direction="upload" source={item.source} target={item.target} sourcePath={item.source?.path ?? item.relativePath} targetPath={item.remotePath}
    onResolve={async (resolution) => { await uploads.resolve(batch.id, { ...resolution, rootId: root.id, itemId: item.id }); setRetry((value) => value + 1); }}
    onCancel={() => uploads.cancel(batch.id)} />;
  return error ? <p className="sftp-error" role="alert">{error}<button onClick={() => setRetry((value) => value + 1)}>重试冲突处理</button></p> : null;
}
