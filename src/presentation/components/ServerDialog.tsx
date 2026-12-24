import { useState, type ReactNode } from 'react';
import { CircleCheck, CircleX, FileText, Folder, Globe2, Info, KeyRound, Layers3, LockKeyhole, Plus, Server, TerminalSquare, UserRound, X, type LucideIcon } from 'lucide-react';
import type { ForwardKind, Server as ServerEntity, SshAdvancedOptions } from '@/domain/entities/server';
import type { ServerFormValues } from '@/application/dto/server-form';
import { errorMessage, isDesktop } from '@/infrastructure/api/ssh-api';
import { useServerStore } from '@/presentation/stores/server-store';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { GroupCreateDialog } from './GroupCreateDialog';
import { useI18n } from '@/presentation/i18n';

type TestStatus = 'testing' | 'success' | 'untrusted' | 'error';

export function ServerDialog({ initial, editing, serverId, onClose, onSave, onDelete }: {
  initial: ServerFormValues; editing: boolean; serverId?: string; onClose: () => void;
  onSave: (values: ServerFormValues) => Promise<void>; onDelete?: () => void;
}) {
  const { t } = useI18n();
  const [values, setValues] = useState(initial);
  const [port, setPort] = useState(String(initial.port));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testStatus, setTestStatus] = useState<TestStatus | null>(null);
  const [testMessage, setTestMessage] = useState('');
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const { groups, servers, addGroup } = useServerStore();
  const testConnection = useSshStore((state) => state.testConnection);
  const selectedGroup = groups.find((group) => group.id === values.groupId);
  const sshOptions: SshAdvancedOptions = values.sshOptions ?? { proxyMode: 'direct', proxyJumpServerIds: [], forwardAgent: false, forwardingProfiles: [] };
  const set = <K extends keyof ServerFormValues>(key: K, value: ServerFormValues[K]) => {
    setTestStatus(null);
    setTestMessage('');
    setValues((current) => ({ ...current, [key]: value }));
  };
  const setSshOptions = (next: Partial<SshAdvancedOptions>) => set('sshOptions', { ...sshOptions, ...next });
  const addForward = (kind: ForwardKind) => setSshOptions({ forwardingProfiles: [...sshOptions.forwardingProfiles, {
    id: crypto.randomUUID(), kind, bindAddress: '127.0.0.1', bindPort: 0,
    destinationHost: kind === 'dynamic' ? undefined : '127.0.0.1', destinationPort: kind === 'dynamic' ? undefined : 22,
    autoStart: true
  }] });
  const validatePort = () => {
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
      setError(t('SSH 端口必须是 1 到 65535 之间的整数。'));
      return false;
    }
    return true;
  };
  const submit = async () => {
    if (saving || testing || creatingGroup || !validatePort()) return;
    setSaving(true); setError(null);
    try { await onSave({ ...values, port: Number(port) }); } catch (e) { setError(errorMessage(e)); } finally { setSaving(false); }
  };
  const checkConnection = async () => {
    if (saving || testing || creatingGroup || !validatePort()) return;
    setError(null);
    setTestStatus(null);
    if (!isDesktop()) {
      setTestStatus('error');
      setTestMessage(t('测试连接需要桌面版 OneShell。'));
      return;
    }
    setTesting(true);
    setTestStatus('testing');
    setTestMessage(t('正在检查 SSH 连接…'));
    try {
      const trusted = await testConnection({
        ...(serverId ? { serverId } : {}),
        host: values.host,
        port: Number(port),
        username: values.username,
        authType: values.authType,
        privateKeyPath: values.privateKeyPath,
        password: values.password || undefined,
        passphrase: values.passphrase || undefined,
        useSavedPassword: editing && !values.password && !values.deletePassword,
        useSavedPassphrase: editing && !values.passphrase && !values.deletePassphrase,
        sshOptions: values.sshOptions
      });
      setTestStatus(trusted ? 'success' : 'untrusted');
      setTestMessage(t(trusted ? 'SSH 连接和认证成功，已断开测试连接。' : 'SSH 服务可达，但主机指纹尚未信任。请先保存配置并通过连接流程核验指纹。'));
    } catch (e) {
      setTestStatus('error');
      setTestMessage(errorMessage(e));
    } finally {
      setTesting(false);
    }
  };
  const busy = saving || testing;
  return <div className="modal-backdrop server-dialog-backdrop"><form className="dialog server-dialog" role="dialog" aria-modal="true" aria-labelledby="server-dialog-title" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
    <header className="server-dialog-heading">
      <span className="server-dialog-icon" aria-hidden="true"><Server size={23} strokeWidth={1.9} /></span>
      <div><h2 id="server-dialog-title">{t(editing ? '编辑服务器' : '添加服务器')}</h2><p>{t(editing ? '更新连接配置并验证 SSH 访问。' : '填写服务器信息，连接前可先进行测试。')}</p></div>
      <button disabled={busy || creatingGroup} type="button" className="icon-button" aria-label={t('关闭弹窗')} onClick={onClose}><X size={17} /></button>
    </header>
    <fieldset className="server-dialog-fields" disabled={busy}>
      <div className="form-grid server-dialog-grid">
        <div className="server-dialog-field full-field">
          <span className="server-dialog-field-label"><Layers3 size={15} aria-hidden="true" />{t('分组')}</span>
          <div className="group-select-control"><span className="group-color-dot" style={{ backgroundColor: selectedGroup?.color ?? '#9ca3af' }} aria-hidden="true" /><select aria-label={t('分组')} value={values.groupId ?? ''} onChange={(event) => set('groupId', event.target.value || null)}><option value="">{t('未分组')}</option>{groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select><button type="button" className="secondary-button" title={t('新建分组')} aria-label={t('新建分组')} onClick={() => setCreatingGroup(true)}><Plus size={14} />{t('新建')}</button></div>
        </div>
        <ServerField icon={Server} label={t('服务器名称')} required><input autoFocus value={values.name} onChange={(event) => set('name', event.target.value)} placeholder={t('例如：我的服务器')} required /></ServerField>
        <ServerField icon={Globe2} label={t('主机地址')} required><input value={values.host} onChange={(event) => set('host', event.target.value)} placeholder="server.example.com" required /></ServerField>
        <ServerField icon={TerminalSquare} label={t('SSH 端口')}><input type="text" inputMode="numeric" pattern="[0-9]+" value={port} onChange={(event) => { setPort(event.target.value); setTestStatus(null); setTestMessage(''); }} required /></ServerField>
        <ServerField icon={UserRound} label={t('用户名')} required><input value={values.username} onChange={(event) => set('username', event.target.value)} placeholder={t('请输入用户名')} required /></ServerField>
        <ServerField icon={KeyRound} label={t('认证方式')}><select value={values.authType} onChange={(event) => set('authType', event.target.value as ServerEntity['authType'])}><option value="password">{t('密码')}</option><option value="privateKey">{t('SSH 私钥')}</option></select></ServerField>
        {values.authType === 'password' ? <>
          <ServerField icon={LockKeyhole} label={t('密码')}><input type="password" autoComplete="new-password" disabled={!isDesktop() || values.deletePassword} value={values.password ?? ''} onChange={(event) => set('password', event.target.value)} placeholder={t(editing ? '留空保留已保存密码' : '输入服务器密码')} /></ServerField>
          {editing && <label className="checkbox-field server-dialog-checkbox"><input type="checkbox" checked={values.deletePassword ?? false} onChange={(event) => set('deletePassword', event.target.checked)} />{t('删除已保存的密码')}</label>}
        </> : <>
          <ServerField icon={KeyRound} label={t('本地私钥绝对路径')} required><input value={values.privateKeyPath ?? ''} onChange={(event) => set('privateKeyPath', event.target.value)} placeholder="C:\Users\you\.ssh\id_ed25519" required /></ServerField>
          <ServerField icon={LockKeyhole} label={t('私钥口令（可选）')}><input type="password" autoComplete="new-password" disabled={!isDesktop() || values.deletePassphrase} value={values.passphrase ?? ''} onChange={(event) => set('passphrase', event.target.value)} placeholder={t(editing ? '留空保留已保存口令' : '未加密私钥可留空')} /></ServerField>
          {editing && <label className="checkbox-field server-dialog-checkbox"><input type="checkbox" checked={values.deletePassphrase ?? false} onChange={(event) => set('deletePassphrase', event.target.checked)} />{t('删除已保存的私钥口令')}</label>}
        </>}
        <ServerField icon={Folder} label={t('SFTP 本地初始目录')}><textarea rows={2} value={values.sftpLocalPaths ?? ''} onChange={(event) => set('sftpLocalPaths', event.target.value)} placeholder={t('每行一个路径，例如：/home/user')} /></ServerField>
        <ServerField icon={Folder} label={t('SFTP 远程初始目录')}><textarea rows={2} value={values.sftpRemotePaths ?? ''} onChange={(event) => set('sftpRemotePaths', event.target.value)} placeholder={t('每行一个路径，例如：/home/user')} /></ServerField>
        <p className="form-note server-dialog-note"><Info size={14} aria-hidden="true" />{t('初始目录请每行填写一个绝对路径；路径无效、不存在或无法读取时，自动打开默认目录。')}</p>
        <ServerField icon={FileText} label={t('备注')} className="full-field"><textarea value={values.remark} onChange={(event) => set('remark', event.target.value)} rows={2} maxLength={200} placeholder={t('请输入备注信息（可选）')} /><span className="server-dialog-character-count">{values.remark.length}/200</span></ServerField>
      </div>
      <section className="server-advanced-section">
        <button type="button" className="server-advanced-toggle" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((open) => !open)}><span>{t('SSH 高级')}</span><span>{advancedOpen ? '⌃' : '⌄'}</span></button>
        {advancedOpen && <div className="server-advanced-content">
          <div className="form-grid server-dialog-grid">
            <ServerField icon={Globe2} label={t('代理模式')}>
              <select value={sshOptions.proxyMode} onChange={(event) => setSshOptions({ proxyMode: event.target.value as SshAdvancedOptions['proxyMode'] })}>
                <option value="direct">{t('直接连接')}</option><option value="jump">{t('ProxyJump 跳板机')}</option><option value="command">{t('ProxyCommand')}</option>
              </select>
            </ServerField>
            {sshOptions.proxyMode === 'jump' && <ServerField icon={Server} label={t('跳板机')}>
              <select value={sshOptions.proxyJumpServerIds[0] ?? ''} onChange={(event) => setSshOptions({ proxyJumpServerIds: event.target.value ? [event.target.value] : [] })}>
                <option value="">{t('选择跳板机')}</option>{servers.filter((server) => server.id !== serverId).map((server) => <option key={server.id} value={server.id}>{server.name} ({server.host})</option>)}
              </select>
            </ServerField>}
            {sshOptions.proxyMode === 'command' && <ServerField icon={TerminalSquare} label={t('ProxyCommand')} className="full-field"><input value={sshOptions.proxyCommand ?? ''} onChange={(event) => setSshOptions({ proxyCommand: event.target.value })} placeholder="ssh -W %h:%p bastion" /></ServerField>}
            <label className="checkbox-field server-dialog-checkbox"><input type="checkbox" checked={sshOptions.forwardAgent} onChange={(event) => setSshOptions({ forwardAgent: event.target.checked })} />{t('启用 SSH Agent forwarding')}</label>
            <ServerField icon={FileText} label={t('SSH config 别名')}><input value={sshOptions.sshConfigAlias ?? ''} onChange={(event) => setSshOptions({ sshConfigAlias: event.target.value })} placeholder={t('可选，例如 production')} /></ServerField>
          </div>
          <div className="forward-profile-editor">
            <div className="forward-profile-heading"><strong>{t('端口转发规则')}</strong><span className="form-note">{t('连接后可自动启动')}</span></div>
            {sshOptions.forwardingProfiles.map((profile) => <div className="forward-profile-row" key={profile.id}>
              <select value={profile.kind} onChange={(event) => setSshOptions({ forwardingProfiles: sshOptions.forwardingProfiles.map((item) => item.id === profile.id ? { ...item, kind: event.target.value as ForwardKind } : item) })}><option value="local">{t('本地')}</option><option value="remote">{t('远程')}</option><option value="dynamic">SOCKS</option></select>
              <input aria-label={t('绑定地址')} value={profile.bindAddress} onChange={(event) => setSshOptions({ forwardingProfiles: sshOptions.forwardingProfiles.map((item) => item.id === profile.id ? { ...item, bindAddress: event.target.value } : item) })} />
              <input aria-label={t('绑定端口')} type="number" min="0" max="65535" value={profile.bindPort} onChange={(event) => setSshOptions({ forwardingProfiles: sshOptions.forwardingProfiles.map((item) => item.id === profile.id ? { ...item, bindPort: Number(event.target.value) } : item) })} />
              {profile.kind !== 'dynamic' && <><input aria-label={t('目标主机')} value={profile.destinationHost ?? ''} onChange={(event) => setSshOptions({ forwardingProfiles: sshOptions.forwardingProfiles.map((item) => item.id === profile.id ? { ...item, destinationHost: event.target.value } : item) })} /><input aria-label={t('目标端口')} type="number" min="1" max="65535" value={profile.destinationPort ?? 22} onChange={(event) => setSshOptions({ forwardingProfiles: sshOptions.forwardingProfiles.map((item) => item.id === profile.id ? { ...item, destinationPort: Number(event.target.value) } : item) })} /></>}
              <button type="button" className="icon-button" aria-label={t('删除')} onClick={() => setSshOptions({ forwardingProfiles: sshOptions.forwardingProfiles.filter((item) => item.id !== profile.id) })}><X size={14} /></button>
            </div>)}
            <div className="forward-profile-actions"><button type="button" className="secondary-button" onClick={() => addForward('local')}>{t('添加本地转发')}</button><button type="button" className="secondary-button" onClick={() => addForward('remote')}>{t('添加远程转发')}</button><button type="button" className="secondary-button" onClick={() => addForward('dynamic')}>{t('添加 SOCKS')}</button></div>
          </div>
        </div>}
      </section>
      <p className="form-note server-dialog-credential-note">{t(isDesktop() ? '密码和私钥口令仅保存到操作系统凭据库，SQLite 只保存引用。' : '浏览器预览不保存凭据，配置仅在当前页面有效。')}</p>
    </fieldset>
    {error && <p className="connection-error" role="alert">{error}</p>}
    <footer className="dialog-footer server-dialog-footer">
      {onDelete && <button disabled={busy || creatingGroup} type="button" className="danger-button" onClick={onDelete}>{t('删除服务器及凭据')}</button>}
      <div className="server-test-feedback">
        {testStatus && <p className={`server-test-result ${testStatus}`} role={testStatus === 'error' ? 'alert' : 'status'} aria-live="polite">
          {testStatus === 'success' ? <CircleCheck size={15} aria-hidden="true" /> : testStatus === 'error' ? <CircleX size={15} aria-hidden="true" /> : <Info size={15} aria-hidden="true" />}
          <span>{testMessage}</span>
        </p>}
      </div>
      <button disabled={busy || creatingGroup} type="button" className="secondary-button server-test-button" onClick={() => void checkConnection()}><TerminalSquare size={15} aria-hidden="true" />{t(testing ? '测试中…' : '测试连接')}</button>
      <button disabled={busy || creatingGroup} type="button" className="secondary-button" onClick={onClose}>{t('取消')}</button>
      <button disabled={busy || creatingGroup} type="submit" className="primary-button"><Server size={15} aria-hidden="true" />{t(saving ? '保存中…' : '保存服务器')}</button>
    </footer>
  </form>
    {creatingGroup && <GroupCreateDialog onSave={async (input) => { const group = await addGroup(input); set('groupId', group.id); setCreatingGroup(false); }} onCancel={() => setCreatingGroup(false)} />}
  </div>;
}

function ServerField({ icon: Icon, label, required = false, className = '', children }: {
  icon: LucideIcon; label: string; required?: boolean; className?: string; children: ReactNode;
}) {
  return <label className={`server-dialog-field ${className}`}>
    <span className="server-dialog-field-label"><Icon size={15} aria-hidden="true" />{label}{required && <span className="server-dialog-required" aria-hidden="true">*</span>}</span>
    {children}
  </label>;
}
