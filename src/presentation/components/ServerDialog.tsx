import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { ServerFormValues } from '@/application/dto/server-form';
import { errorMessage, isDesktop } from '@/infrastructure/api/ssh-api';
import { useServerStore } from '@/presentation/stores/server-store';
import { GroupEditor } from './GroupEditor';
import { useI18n } from '@/presentation/i18n';

export function ServerDialog({ initial, editing, onClose, onSave, onDelete }: {
  initial: ServerFormValues; editing: boolean; onClose: () => void;
  onSave: (values: ServerFormValues) => Promise<void>; onDelete?: () => void;
}) {
  const { t } = useI18n();
  const [values, setValues] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const { groups, addGroup } = useServerStore();
  const selectedGroup = groups.find((group) => group.id === values.groupId);
  const set = <K extends keyof ServerFormValues>(key: K, value: ServerFormValues[K]) => setValues((current) => ({ ...current, [key]: value }));
  const submit = async () => {
    if (saving || creatingGroup) return;
    setSaving(true); setError(null);
    try { await onSave(values); } catch (e) { setError(errorMessage(e)); } finally { setSaving(false); }
  };
  return <div className="modal-backdrop"><form className="dialog" role="dialog" aria-modal="true" aria-labelledby="server-dialog-title" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
    <div className="dialog-heading"><h2 id="server-dialog-title">{t(editing ? '编辑服务器' : '添加服务器')}</h2><button disabled={saving} type="button" className="icon-button" aria-label={t('关闭弹窗')} onClick={onClose}><X size={16} /></button></div>
    <div className="form-grid">
      <label>{t('服务器名称')}<input autoFocus value={values.name} onChange={(e) => set('name', e.target.value)} required /></label>
      <label>{t('主机地址')}<input value={values.host} onChange={(e) => set('host', e.target.value)} placeholder="server.example.com" required /></label>
      <label>{t('SSH 端口')}<input type="number" min="1" max="65535" value={values.port} onChange={(e) => set('port', Number(e.target.value))} required /></label>
      <label>{t('用户名')}<input value={values.username} onChange={(e) => set('username', e.target.value)} required /></label>
      <div className="group-field"><label htmlFor="server-group">{t('分组')}</label><div className="group-select-control"><span className="group-color-dot" style={{ backgroundColor: selectedGroup?.color ?? '#9ca3af' }} aria-hidden="true" /><select id="server-group" value={values.groupId ?? ''} disabled={saving || creatingGroup} onChange={(e) => set('groupId', e.target.value || null)}><option value="">{t('未分组')}</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select><button type="button" className="secondary-button" title={t('新建分组')} aria-label={t('新建分组')} disabled={saving || creatingGroup} onClick={() => setCreatingGroup(true)}><Plus size={13} />{t('新建')}</button></div></div>
      <label>{t('认证方式')}<select value={values.authType} onChange={(e) => set('authType', e.target.value as ServerFormValues['authType'])}><option value="password">{t('密码')}</option><option value="privateKey">{t('SSH 私钥')}</option></select></label>
      {values.authType === 'password' ? <>
        <label>{t('密码')}<input type="password" autoComplete="new-password" disabled={!isDesktop() || values.deletePassword} value={values.password ?? ''} onChange={(e) => set('password', e.target.value)} placeholder={t(editing ? '留空保留已保存密码' : '保存至系统凭据库')} /></label>
        {editing && <label className="checkbox-field"><input type="checkbox" checked={values.deletePassword ?? false} onChange={(e) => set('deletePassword', e.target.checked)} />{t('删除已保存的密码')}</label>}
      </> : <>
        <label>{t('本地私钥绝对路径')}<input value={values.privateKeyPath ?? ''} onChange={(e) => set('privateKeyPath', e.target.value)} placeholder="C:\Users\you\.ssh\id_ed25519" required /></label>
        <label>{t('私钥口令（可选）')}<input type="password" autoComplete="new-password" disabled={!isDesktop() || values.deletePassphrase} value={values.passphrase ?? ''} onChange={(e) => set('passphrase', e.target.value)} placeholder={t(editing ? '留空保留已保存口令' : '未加密私钥可留空')} /></label>
        {editing && <label className="checkbox-field"><input type="checkbox" checked={values.deletePassphrase ?? false} onChange={(e) => set('deletePassphrase', e.target.checked)} />{t('删除已保存的私钥口令')}</label>}
      </>}
    </div>
    {creatingGroup && <div className="server-group-editor"><GroupEditor onSave={async (input) => { const group = await addGroup(input); set('groupId', group.id); setCreatingGroup(false); }} onCancel={() => setCreatingGroup(false)} /><p className="form-note">{t('新建分组会立即保存，可在设置中管理。')}</p></div>}
    <div className="form-grid">
      <label>{t('SFTP 本地初始目录')}<input value={values.sftpLocalPath ?? ''} onChange={(e) => set('sftpLocalPath', e.target.value)} placeholder={t('留空使用本地用户目录')} /></label>
      <label>{t('SFTP 远程初始目录')}<input value={values.sftpRemotePath ?? ''} onChange={(e) => set('sftpRemotePath', e.target.value)} placeholder={t('留空使用远程用户目录')} /></label>
    </div>
    <p className="form-note">{t('初始目录请填写绝对路径；路径无效、不存在或无法读取时，自动打开默认目录。')}</p>
    <label className="full-field">{t('备注')}<textarea value={values.remark} onChange={(e) => set('remark', e.target.value)} rows={2} /></label>
    <p className="form-note">{t(isDesktop() ? '密码和私钥口令仅保存到操作系统凭据库，SQLite 只保存引用。' : '浏览器预览不保存凭据，配置仅在当前页面有效。')}</p>
    {error && <p className="connection-error" role="alert">{error}</p>}
    <div className="dialog-footer">{onDelete && <button disabled={saving} type="button" className="danger-button" onClick={onDelete}>{t('删除服务器及凭据')}</button>}<span className="dialog-spacer" /><button disabled={saving} type="button" className="secondary-button" onClick={onClose}>{t('取消')}</button><button disabled={saving || creatingGroup} type="submit" className="primary-button">{t(saving ? '保存中…' : '保存服务器')}</button></div>
  </form></div>;
}
