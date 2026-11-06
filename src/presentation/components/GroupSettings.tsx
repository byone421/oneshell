import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useServerStore } from '@/presentation/stores/server-store';
import { errorMessage, isDesktop } from '@/infrastructure/api/ssh-api';
import { GroupEditor } from './GroupEditor';

export function GroupSettings() {
  const { groups, servers, addGroup, updateGroup, removeGroup } = useServerStore();
  const [editor, setEditor] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async (id: string) => {
    if (busy) return;
    setBusy(true); setError(null);
    try { await removeGroup(id); setConfirm(null); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };
  const locked = busy || editor !== null || confirm !== null;
  return <section className="group-settings" aria-label="服务器分组管理">
    <div className="group-settings-heading"><div><h3>服务器分组</h3><p>用名称和颜色区分服务器。删除分组后，服务器移至“未分组”。</p></div><button className="secondary-button" disabled={locked} onClick={() => { setError(null); setEditor('new'); }}><Plus size={14} />新增分组</button></div>
    {!isDesktop() && <p className="form-note">浏览器预览中的修改仅在当前页面有效。</p>}
    {editor === 'new' && <GroupEditor onSave={async (input) => { await addGroup(input); setEditor(null); }} onCancel={() => setEditor(null)} />}
    <div className="group-settings-list">
      {groups.map((group) => <div className="group-settings-item" key={group.id}>
        <div className="group-settings-row"><span className="group-color-dot" style={{ backgroundColor: group.color }} aria-hidden="true" /><strong title={group.name}>{group.name}</strong><span className="group-server-count">{servers.filter((server) => server.groupId === group.id).length} 台服务器</span><button className="secondary-button" disabled={locked} aria-label={`编辑分组 ${group.name}`} onClick={() => { setError(null); setEditor(group.id); }}>编辑</button><button className="danger-button" disabled={locked} aria-label={`删除分组 ${group.name}`} onClick={() => { setError(null); setConfirm(group.id); }}>删除</button></div>
        {editor === group.id && <GroupEditor initial={group} onSave={async (input) => { await updateGroup(group.id, input); setEditor(null); }} onCancel={() => setEditor(null)} />}
        {confirm === group.id && <div className="group-delete-confirm" role="group" aria-label={`删除分组 ${group.name} 的确认`}><p>删除“{group.name}”？其中 {servers.filter((server) => server.groupId === group.id).length} 台服务器将移至“未分组”，连接和凭据会保留。</p><div><button className="secondary-button" disabled={busy} onClick={() => setConfirm(null)}>取消</button><button className="danger-button" disabled={busy} onClick={() => void remove(group.id)}>{busy ? '删除中…' : '确认删除'}</button></div></div>}
      </div>)}
    </div>
    {!groups.length && editor === null && <p className="form-note">还没有分组，点击“新增分组”开始整理服务器。</p>}
    {error && <p className="connection-error" role="alert">{error}</p>}
  </section>;
}
