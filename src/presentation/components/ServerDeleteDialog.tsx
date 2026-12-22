import { useEffect, useRef, useState } from 'react';
import type { Server } from '@/domain/entities/server';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { useI18n } from '@/presentation/i18n';

export function ServerDeleteDialog({ server, onCancel, onConfirm }: {
  server: Server;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await onConfirm(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  };

  return <dialog ref={dialog} className="dialog server-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="server-delete-title" aria-describedby="server-delete-description" aria-busy={busy}
    onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}>
    <h2 id="server-delete-title">{t('删除服务器')}</h2>
    <p id="server-delete-description">{t('确定删除服务器“{name}”及其保存的凭据？此操作无法撤销。', { name: server.name })}</p>
    {error && <p className="connection-error" role="alert">{error}</p>}
    <div className="dialog-footer">
      <span className="dialog-spacer" />
      <button type="button" className="secondary-button" autoFocus disabled={busy} onClick={onCancel}>{t('取消')}</button>
      <button type="button" className="danger-button" disabled={busy} onClick={() => void confirm()}>{t(busy ? '删除中…' : '确认删除')}</button>
    </div>
  </dialog>;
}
