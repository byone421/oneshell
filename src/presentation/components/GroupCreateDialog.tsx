import { useEffect, useRef, useState } from 'react';
import type { ServerGroupInput } from '@/domain/entities/server';
import { useI18n } from '@/presentation/i18n';
import { GroupEditor } from './GroupEditor';

export function GroupCreateDialog({ onSave, onCancel }: {
  onSave: (input: ServerGroupInput) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  return <dialog ref={dialog} className="dialog group-create-dialog" aria-modal="true" aria-labelledby="group-create-title" aria-busy={saving}
    onCancel={(event) => { event.preventDefault(); if (!saving) onCancel(); }}>
    <header className="dialog-heading"><h2 id="group-create-title">{t('新建分组')}</h2></header>
    <GroupEditor onSave={async (input) => {
      setSaving(true);
      try { await onSave(input); }
      finally { setSaving(false); }
    }} onCancel={onCancel} />
    <p className="form-note">{t('新建分组会立即保存，可在设置中管理。')}</p>
  </dialog>;
}
