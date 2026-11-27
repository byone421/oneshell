import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Activity, ChevronDown, ChevronUp, FolderTree, Monitor, Unplug } from 'lucide-react';
import '@xterm/xterm/css/xterm.css';
import type { TerminalTab } from '@/domain/entities/terminal';
import { createTerminalInput, createTerminalUseCases } from '@/application/use-cases/terminal';
import { terminalGateway } from '@/infrastructure/api/terminal-api';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { useTerminalStore } from '@/presentation/stores/terminal-store';
import { useI18n } from '@/presentation/i18n';
import { type QuickCommand } from '@/presentation/stores/quick-command-store';
import { windowApi } from '@/infrastructure/api/window-api';
import { renderQuickCommand } from '@/application/use-cases/quick-commands';

const useCases = createTerminalUseCases(terminalGateway);
export function TerminalView({ tab, active, rightPanel, onTogglePanel }: { tab: TerminalTab; active: boolean; rightPanel: 'sftp' | 'monitor' | 'services' | null; onTogglePanel: (panel: 'sftp' | 'monitor' | 'services') => void }) {
  const { t } = useI18n();
  const element = useRef<HTMLDivElement>(null);
  const runtime = useRef<{ terminal: Terminal; fit: () => void; search: SearchAddon; sendCommand: (command: string) => boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('正在打开终端…');
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [command, setCommand] = useState('');
  const [commandExpanded, setCommandExpanded] = useState(false);
  const [pathCommand, setPathCommand] = useState<QuickCommand | null>(null);
  const [argumentPath, setArgumentPath] = useState('');
  const commandInput = useRef<HTMLTextAreaElement>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; selection: string } | null>(null);
  const [canSend, setCanSend] = useState(false);
  const [generation, setGeneration] = useState(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const sessionStatus = useSshStore((s) => s.sessions[tab.sessionId]?.status);

  useEffect(() => {
    const selectCommand = (event: StorageEvent) => {
      if (!active || event.key !== 'oneshell-quick-command-selected' || !event.newValue) return;
      try {
        const selected = (JSON.parse(event.newValue) as { item: QuickCommand }).item;
        if (selected.serverId && selected.serverId !== tab.serverId) return;
        if (selected.promptForPath) { setArgumentPath(''); setPathCommand(selected); }
        else { setCommand(selected.command); commandInput.current?.focus(); }
      } catch { return; }
    };
    window.addEventListener('storage', selectCommand);
    return () => window.removeEventListener('storage', selectCommand);
  }, [active, tab.serverId]);

  useEffect(() => {
    if (sessionStatus === 'disconnected') useTerminalStore.getState().remove(tab.id);
  }, [sessionStatus, tab.id]);

  useEffect(() => {
    if (!element.current) return;
    const container = element.current;
    let disposed = false;
    let ready = false;
    let closed = false;
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    let lastSize = '';
    const info = { sessionId: tab.sessionId, channelId: crypto.randomUUID() };
    const terminal = new Terminal({
      cursorBlink: true, fontSize: 14, fontFamily: 'Cascadia Code, Consolas, Menlo, monospace', scrollback: 5000,
      allowProposedApi: true, theme: { background: '#171b22', foreground: '#dbe2ec', cursor: '#e4e9f1', selectionBackground: '#44516c' }
    });
    const fitAddon = new FitAddon();
    const search = new SearchAddon();
    terminal.loadAddon(fitAddon); terminal.loadAddon(search);
    terminal.loadAddon(new Unicode11Addon()); terminal.unicode.activeVersion = '11';
    terminal.loadAddon(new WebLinksAddon((_event, uri) => {
      // Only user-clicked web URLs can open a browser; terminal control sequences cannot launch arbitrary schemes.
      if (/^https?:\/\//i.test(uri)) window.open(uri, '_blank', 'noopener,noreferrer');
    }));
    terminal.open(container);
    const fail = (e: unknown) => { if (!disposed) setError(errorMessage(e)); };
    const input = createTerminalInput((bytes) => useCases.write(info, bytes), fail);
    const onData = terminal.onData((data) => { if (ready && !closed) input.push(new TextEncoder().encode(data)); });
    const onBinary = terminal.onBinary((data) => { if (ready && !closed) input.push(Uint8Array.from(data, (char) => char.charCodeAt(0))); });
    const fit = () => {
      if (disposed || !container.clientWidth || !container.clientHeight) return;
      fitAddon.fit();
      const size = `${terminal.cols}:${terminal.rows}`;
      if (!ready || closed || size === lastSize) return;
      lastSize = size;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { void useCases.resize(info, { cols: terminal.cols, rows: terminal.rows }).catch(fail); }, 40);
    };
    runtime.current = { terminal, fit, search, sendCommand: (command) => ready && !closed && input.push(new TextEncoder().encode(`${command}\r`)) };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    setError(null); setStatus('正在打开终端…'); setCanSend(false);
    void useCases.open(info, { cols: terminal.cols, rows: terminal.rows }, (packet) => {
      if (disposed || packet.sessionId !== info.sessionId || packet.channelId !== info.channelId) return;
      if (packet.closed) {
        closed = true; input.dispose(); setCanSend(false);
        setStatus(packet.exitCode === null ? '终端已关闭' : `Shell 已退出（${packet.exitCode}）`);
        if (packet.error) setError(packet.error);
        return;
      }
      terminal.write(Uint8Array.from(packet.data), () => {
        if (!disposed) void useCases.acknowledge(info, packet.sequence).catch((e: unknown) => { if (!closed) fail(e); });
      });
    }).then(() => {
      if (disposed) { void useCases.close(info).catch(() => {}); return; }
      ready = true;
      if (!closed) {
        setStatus('已连接'); setCanSend(true); fit();
        const focused = document.activeElement;
        if (activeRef.current && !focused?.closest('input, [role="dialog"]')) terminal.focus();
      }
    }).catch(fail);
    return () => {
      disposed = true; ready = false;
      if (resizeTimer) clearTimeout(resizeTimer);
      observer.disconnect(); input.dispose(); onData.dispose(); onBinary.dispose(); terminal.dispose();
      runtime.current = null;
      void useCases.close(info).catch(() => {});
    };
  }, [tab.sessionId, generation]);

  useEffect(() => { if (active) requestAnimationFrame(() => { runtime.current?.fit(); runtime.current?.terminal.focus(); }); }, [active]);
  const reconnect = async () => {
    if (sessionStatus === 'connected') { setGeneration((n) => n + 1); return; }
    await useSshStore.getState().connect(tab.serverId);
  };
  const find = (previous = false) => {
    if (previous) runtime.current?.search.findPrevious(query); else runtime.current?.search.findNext(query);
  };
  const copySelection = async () => {
    if (!contextMenu?.selection) return;
    try { await navigator.clipboard.writeText(contextMenu.selection); }
    catch (e) { setError(errorMessage(e)); }
    setContextMenu(null);
    runtime.current?.terminal.focus();
  };
  const pasteClipboard = async () => {
    const terminal = runtime.current?.terminal;
    if (!terminal || !active || !canSend) return;
    try {
      const text = await navigator.clipboard.readText();
      if (activeRef.current && text) terminal.paste(text);
    } catch (e) { setError(errorMessage(e)); }
    setContextMenu(null);
    if (activeRef.current) terminal.focus();
  };
  const pasteSelection = () => {
    const terminal = runtime.current?.terminal;
    if (terminal && active && canSend && contextMenu?.selection) terminal.paste(contextMenu.selection);
    setContextMenu(null);
    terminal?.focus();
  };
  return <section className="terminal-view" hidden={!active} aria-label={`${tab.title} ${t('终端')}`}>
    <div className="terminal-toolbar">
      <button onClick={() => void reconnect()}>{t('重连')}</button>
      <button onClick={() => { runtime.current?.terminal.clear(); runtime.current?.terminal.focus(); }}>{t('清屏')}</button>
      <button onClick={() => setSearching((s) => !s)}>{t('搜索')}</button>
      <span className="toolbar-spacer" />
      {sessionStatus === 'connected' && <>
        <button className={`tool-toggle ${rightPanel === 'sftp' ? 'active' : ''}`} title={t('远程文件管理（SFTP）')} aria-label={t('文件')} aria-pressed={rightPanel === 'sftp'} onClick={() => onTogglePanel('sftp')}><FolderTree size={14} /><span>{t('文件')}</span></button>
        <button className={`tool-toggle ${rightPanel === 'monitor' ? 'active' : ''}`} title={t('服务器监控')} aria-label={t('监控')} aria-pressed={rightPanel === 'monitor'} onClick={() => onTogglePanel('monitor')}><Monitor size={14} /><span>{t('监控')}</span></button>
        <button className={`tool-toggle ${rightPanel === 'services' ? 'active' : ''}`} title={t('systemctl 服务管理')} aria-label={t('服务')} aria-pressed={rightPanel === 'services'} onClick={() => onTogglePanel('services')}><Activity size={14} /><span>{t('服务')}</span></button>
      </>}
      {status !== '已连接' && <small>{t(status)}</small>}
      <button className="tool-toggle" onClick={() => void useSshStore.getState().disconnect(tab.sessionId)}><Unplug size={14} /><span>{t('断开 SSH')}</span></button>
    </div>
    {searching && <div className="terminal-search"><input autoFocus aria-label={t('搜索终端输出')} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey); } if (e.key === 'Escape') { setSearching(false); runtime.current?.terminal.focus(); } }} placeholder={t('搜索终端输出')} /><button onClick={() => find(true)}>{t('上一个')}</button><button onClick={() => find()}>{t('下一个')}</button><button onClick={() => { setSearching(false); runtime.current?.search.clearDecorations(); runtime.current?.terminal.focus(); }}>{t('关闭')}</button></div>}
    {error && <div className="terminal-error" role="alert">{error}</div>}
    <div className="terminal-surface" onContextMenu={(event) => {
      event.preventDefault(); event.stopPropagation();
      setContextMenu({ x: Math.max(8, Math.min(event.clientX, window.innerWidth - 176)), y: Math.max(8, Math.min(event.clientY, window.innerHeight - 116)), selection: runtime.current?.terminal.getSelection() ?? '' });
    }}><div ref={element} className="xterm-container" /></div>
    {contextMenu && <div className="terminal-context-backdrop" onClick={() => setContextMenu(null)} onContextMenu={(event) => { event.preventDefault(); setContextMenu(null); }}>
      <div className="sftp-context terminal-context" role="menu" aria-label={t('终端操作')} style={{ left: contextMenu.x, top: contextMenu.y }} onClick={(event) => event.stopPropagation()}>
        <button role="menuitem" disabled={!contextMenu.selection} onClick={() => void copySelection()}>{t('复制')}</button>
        <button role="menuitem" disabled={!canSend} onClick={() => void pasteClipboard()}>{t('粘贴')}</button>
        <button role="menuitem" disabled={!contextMenu.selection || !canSend} onClick={pasteSelection}>{t('粘贴已选中')}</button>
      </div>
    </div>}
    {pathCommand && <form className="terminal-command" aria-label={t('填写参数路径')} onSubmit={(event) => {
      event.preventDefault();
      if (!active || !canSend || !argumentPath.trim()) return;
      setCommand(renderQuickCommand(pathCommand.path ?? '', pathCommand.args ?? '', argumentPath));
      setPathCommand(null); commandInput.current?.focus();
    }}>
      <input className="terminal-argument-path" autoFocus aria-label={t('参数路径')} placeholder={t('参数路径')} value={argumentPath} onChange={(event) => setArgumentPath(event.target.value)} />
      <button className="secondary-button" type="button" onClick={() => setPathCommand(null)}>{t('取消')}</button>
      <button type="submit" disabled={!canSend || !argumentPath.trim()}>{t('填入命令')}</button>
    </form>}
    <form className={`terminal-command${commandExpanded ? ' expanded' : ''}`} aria-label={t('发送终端命令')} onSubmit={(event) => {
      event.preventDefault();
      if (active && canSend && command.trim() && runtime.current?.sendCommand(command)) {
        setCommand(''); event.currentTarget.querySelector('textarea')?.focus();
      }
    }}>
      <button className="terminal-command-expand" type="button" aria-label={t(commandExpanded ? '收起命令编辑框' : '展开命令编辑框')} aria-expanded={commandExpanded} title={t(commandExpanded ? '收起' : '展开')} onClick={() => setCommandExpanded((expanded) => !expanded)}>
        {commandExpanded ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
      </button>
      <button className="terminal-quick-command" type="button" aria-label={t('快捷指令')} onClick={() => void windowApi.openQuickCommands('use', tab.serverId)}>{t('快捷指令')}</button>
      <textarea ref={commandInput} aria-label={t('终端命令')} placeholder={t(commandExpanded ? '输入多行命令，Ctrl+Enter 发送' : '输入命令，按 Enter 发送到当前终端')} value={command} disabled={!canSend} autoComplete="off" spellCheck={false} rows={commandExpanded ? 5 : 1}
        onChange={(event) => setCommand(event.target.value)} onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) { event.preventDefault(); return; }
          if (event.ctrlKey || event.metaKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); return; }
          if (!commandExpanded) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
        }} />
      <button type="submit" disabled={!canSend || !command.trim()}>{t('发送')}</button>
    </form>
  </section>;
}
