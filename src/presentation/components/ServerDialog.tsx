import { useState } from 'react';
import { X } from 'lucide-react';
import type { ServerFormValues } from '@/application/dto/server-form';
import { errorMessage, isDesktop } from '@/infrastructure/api/ssh-api';

export function ServerDialog({ initial, editing, onClose, onSave, onDelete }: {
  initial: ServerFormValues; editing: boolean; onClose: () => void;
  onSave: (values: ServerFormValues) => Promise<void>; onDelete?: () => void;
}) {
  const [values, setValues] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof ServerFormValues>(key: K, value: ServerFormValues[K]) => setValues((current) => ({ ...current, [key]: value }));
  const submit = async () => {
    setSaving(true); setError(null);
    try { await onSave(values); } catch (e) { setError(errorMessage(e)); } finally { setSaving(false); }
  };
  return <div className="modal-backdrop"><form className="dialog" role="dialog" aria-modal="true" aria-labelledby="server-dialog-title" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
    <div className="dialog-heading"><h2 id="server-dialog-title">{editing ? '编辑服务器' : '添加服务器'}</h2><button disabled={saving} type="button" className="icon-button" aria-label="关闭弹窗" onClick={onClose}><X size={16} /></button></div>
    <div className="form-grid">
      <label>服务器名称<input value={values.name} onChange={(e) => set('name', e.target.value)} required /></label>
      <label>主机地址<input value={values.host} onChange={(e) => set('host', e.target.value)} placeholder="server.example.com" required /></label>
      <label>SSH 端口<input type="number" min="1" max="65535" value={values.port} onChange={(e) => set('port', Number(e.target.value))} required /></label>
      <label>用户名<input value={values.username} onChange={(e) => set('username', e.target.value)} required /></label>
      <label>分组<select value={values.groupId ?? ''} onChange={(e) => set('groupId', e.target.value || null)}><option value="">未分组</option><option value="production">生产环境</option><option value="personal">个人设备</option></select></label>
      <label>认证方式<select value={values.authType} onChange={(e) => set('authType', e.target.value as ServerFormValues['authType'])}><option value="password">密码</option><option value="privateKey">SSH 私钥</option></select></label>
      {values.authType === 'password' ? <>
        <label>密码<input type="password" autoComplete="new-password" disabled={!isDesktop() || values.deletePassword} value={values.password ?? ''} onChange={(e) => set('password', e.target.value)} placeholder={editing ? '留空保留已保存密码' : '保存至系统凭据库'} /></label>
        <label className="checkbox-field"><input type="checkbox" checked={values.deletePassword ?? false} onChange={(e) => set('deletePassword', e.target.checked)} />删除已保存的密码</label>
      </> : <>
        <label>本地私钥绝对路径<input value={values.privateKeyPath ?? ''} onChange={(e) => set('privateKeyPath', e.target.value)} placeholder="C:\Users\you\.ssh\id_ed25519" required /></label>
        <label>私钥口令（可选）<input type="password" autoComplete="new-password" disabled={!isDesktop() || values.deletePassphrase} value={values.passphrase ?? ''} onChange={(e) => set('passphrase', e.target.value)} placeholder={editing ? '留空保留已保存口令' : '未加密私钥可留空'} /></label>
        <label className="checkbox-field"><input type="checkbox" checked={values.deletePassphrase ?? false} onChange={(e) => set('deletePassphrase', e.target.checked)} />删除已保存的私钥口令</label>
      </>}
    </div>
    <label className="full-field">备注<textarea value={values.remark} onChange={(e) => set('remark', e.target.value)} rows={2} /></label>
    <p className="form-note">{isDesktop() ? '密码和私钥口令仅保存到操作系统凭据库，SQLite 只保存引用。' : '浏览器预览不保存凭据，配置仅在当前页面有效。'}</p>
    {error && <p className="connection-error" role="alert">{error}</p>}
    <div className="dialog-footer">{onDelete && <button disabled={saving} type="button" className="danger-button" onClick={onDelete}>删除服务器及凭据</button>}<span className="dialog-spacer" /><button disabled={saving} type="button" className="secondary-button" onClick={onClose}>取消</button><button disabled={saving} type="submit" className="primary-button">{saving ? '保存中…' : '保存服务器'}</button></div>
  </form></div>;
}
