import { useEffect, useState, type FormEvent } from 'react';
import { useI18n } from '@/presentation/i18n';
import { useQuickCommandStore, type QuickCommand } from '@/presentation/stores/quick-command-store';
import { useServerStore } from '@/presentation/stores/server-store';
import { windowApi } from '@/infrastructure/api/window-api';

const empty: QuickCommand = { id: '', name: '', group: '', command: '', serverId: null };

export function QuickCommandEditorWindow() {
  const { t } = useI18n();
  const servers = useServerStore((state) => state.servers);
  const [draft, setDraft] = useState(empty);
  useEffect(() => { void useServerStore.getState().load(); }, []);

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft.name.trim() || !draft.group.trim() || !draft.command.trim()) return;
    useQuickCommandStore.getState().save({ ...draft, id: crypto.randomUUID(), name: draft.name.trim(), group: draft.group.trim(), command: draft.command.trim() });
    void windowApi.destroy();
  };

  return <main className="quick-command-window quick-command-editor-window" data-theme={localStorage.getItem('oneshell-theme') === 'dark' ? 'dark' : 'light'}>
    <section className="quick-command-editor">
      <header><span className="eyebrow">{t('快捷指令')}</span><h1>{t('新增快捷指令')}</h1><p>{t('填写名称、分组和要插入终端的命令。')}</p></header>
      <form className="quick-command-form" onSubmit={save}>
        <label>{t('指令名称')}<input required autoFocus value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
        <label>{t('分组名称')}<input required value={draft.group} onChange={(event) => setDraft({ ...draft, group: event.target.value })} /></label>
        <label>{t('适用服务器')}<select value={draft.serverId ?? ''} onChange={(event) => setDraft({ ...draft, serverId: event.target.value || null })}><option value="">{t('全部服务器')}</option>{servers.map((server) => <option key={server.id} value={server.id}>{server.name}</option>)}</select></label>
        <label className="quick-command-editor-command">{t('命令和参数')}<textarea required value={draft.command} placeholder={t('命令和参数，可带参数，例如 tail -n 100 /var/log/syslog')} onChange={(event) => setDraft({ ...draft, command: event.target.value })} /></label>
        <div className="quick-command-editor-actions"><button className="secondary-button" type="button" onClick={() => void windowApi.destroy()}>{t('取消')}</button><button className="primary-button" type="submit" disabled={!draft.name.trim() || !draft.group.trim() || !draft.command.trim()}>{t('添加快捷指令')}</button></div>
      </form>
    </section>
  </main>;
}
