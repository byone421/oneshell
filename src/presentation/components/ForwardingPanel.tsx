import { useEffect, useState } from 'react';
import { ArrowDownUp, LoaderCircle, Plus, Square, X } from 'lucide-react';
import type { ForwardRuntime, Server } from '@/domain/entities/server';
import { sshForwardingGateway, errorMessage, isDesktop } from '@/infrastructure/api/ssh-api';
import { useI18n } from '@/presentation/i18n';

export function ForwardingPanel({ sessionId, server, onClose }: { sessionId: string; server: Server | null; onClose: () => void }) {
  const { t } = useI18n();
  const [items, setItems] = useState<ForwardRuntime[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = async () => { if (!isDesktop()) return; try { setItems(await sshForwardingGateway.list(sessionId)); } catch (e) { setError(errorMessage(e)); } };
  useEffect(() => { void refresh(); }, [sessionId]);
  const start = async (profile: NonNullable<Server['sshOptions']>['forwardingProfiles'][number]) => {
    setBusy(true); setError(null);
    try { const runtime = await sshForwardingGateway.start(sessionId, profile); setItems((current) => [...current.filter((item) => item.id !== runtime.id), runtime]); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  const stop = async (id: string) => { setBusy(true); try { await sshForwardingGateway.stop(sessionId, id); setItems((current) => current.filter((item) => item.id !== id)); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); } };
  const profiles = server?.sshOptions?.forwardingProfiles ?? [];
  return <aside className="forwarding-panel" aria-label={t('端口转发')}>
    <header className="panel-heading"><div><h2><ArrowDownUp size={15} />{t('端口转发')}</h2><p>{t('管理当前 SSH 会话的端口转发。')}</p></div><button className="icon-button" onClick={onClose} aria-label={t('关闭')}><X size={15} /></button></header>
    {!isDesktop() && <p className="form-note">{t('端口转发需要桌面版 OneShell。')}</p>}
    {error && <p className="connection-error" role="alert">{error}</p>}
    <div className="forwarding-list">{items.map((item) => <div className="forwarding-runtime-row" key={item.id}><span><strong>{item.kind === 'dynamic' ? 'SOCKS' : item.kind === 'local' ? t('本地') : t('远程')}</strong><small>{item.bindAddress}:{item.bindPort}{item.destinationHost ? ` → ${item.destinationHost}:${item.destinationPort}` : ''}</small></span><button className="icon-button" disabled={busy} onClick={() => void stop(item.id)} aria-label={t('停止')}><Square size={13} /></button></div>)}{!items.length && <p className="form-note">{t('暂无运行中的转发。')}</p>}</div>
    {profiles.length > 0 && <div className="forwarding-saved"><h3>{t('已保存规则')}</h3>{profiles.map((profile) => <button className="forwarding-saved-row" key={profile.id} disabled={busy || items.some((item) => item.id === profile.id)} onClick={() => void start(profile)}><span>{profile.kind === 'dynamic' ? 'SOCKS' : profile.kind === 'local' ? t('本地') : t('远程')} {profile.bindAddress}:{profile.bindPort}</span>{items.some((item) => item.id === profile.id) ? <Square size={13} /> : busy ? <LoaderCircle size={13} /> : <Plus size={13} />}</button>)}</div>}
  </aside>;
}
