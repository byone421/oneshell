import { useState } from 'react';
import type { ServerGroupInput } from '@/domain/entities/server';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { useI18n } from '@/presentation/i18n';

const colors = [
  ['灰色', '#9ca3af'], ['绿色', '#22c55e'], ['黄色', '#eab308'], ['橙色', '#f97316'],
  ['红色', '#ef4444'], ['蓝色', '#3b82f6'], ['紫色', '#a855f7']
] as const;

export function GroupEditor({ initial, onSave, onCancel }: {
  initial?: ServerGroupInput; onSave: (input: ServerGroupInput) => Promise<void>; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initial?.name ?? '');
  const [color, setColor] = useState(initial?.color ?? '#3b82f6');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (saving) return;
    setSaving(true); setError(null);
    try { await onSave({ name, color }); }
    catch (e) { setError(errorMessage(e)); }
    finally { setSaving(false); }
  };
  return <div className="group-editor" role="group" aria-label={t(initial ? '编辑分组' : '新建分组')} onKeyDown={(event) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && event.target instanceof HTMLInputElement && event.target.type === 'text') { event.preventDefault(); void save(); }
  }}>
    <label className="group-name-field">{t('分组名称')}<input autoFocus type="text" maxLength={50} value={name} disabled={saving} placeholder={t('例如：测试环境')} onChange={(e) => { setName(e.target.value); setError(null); }} /></label>
    <div className="group-color-field"><span>{t('颜色')}</span><div className="group-colors" role="group" aria-label={t('分组颜色')}>
      {colors.map(([label, value]) => <button key={value} type="button" className="color-swatch" style={{ backgroundColor: value }} aria-label={t(label)} aria-pressed={color === value} title={t(label)} disabled={saving} onClick={() => setColor(value)} />)}
      <label className="custom-color" title={t('自定义颜色')}><span>{t('自定义')}</span><input type="color" aria-label={t('自定义分组颜色')} value={color} disabled={saving} onChange={(e) => setColor(e.target.value)} /></label>
    </div></div>
    {error && <p className="connection-error" role="alert">{t(error)}</p>}
    <div className="group-editor-actions"><button type="button" className="secondary-button" disabled={saving} onClick={onCancel}>{t('取消')}</button><button type="button" className="primary-button" disabled={saving} onClick={() => void save()}>{t(saving ? '保存中…' : '保存分组')}</button></div>
  </div>;
}
