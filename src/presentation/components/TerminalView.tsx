import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type SyntheticEvent } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Activity, ArrowDownUp, ChevronDown, ChevronUp, Eye, EyeOff, FolderTree, Monitor, Unplug } from 'lucide-react';
import '@xterm/xterm/css/xterm.css';
import type { TerminalTab } from '@/domain/entities/terminal';
import { resolveTerminalTheme, type Theme, type TerminalThemeId } from '@/presentation/themes';
import { createTerminalInput, createTerminalUseCases } from '@/application/use-cases/terminal';
import { terminalGateway } from '@/infrastructure/api/terminal-api';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { useTerminalStore } from '@/presentation/stores/terminal-store';
import { useI18n } from '@/presentation/i18n';
import { clipboard } from '@/presentation/clipboard';
import { type QuickCommand } from '@/presentation/stores/quick-command-store';
import { windowApi } from '@/infrastructure/api/window-api';
import { renderQuickCommand } from '@/application/use-cases/quick-commands';
import { createCommandBlockSession } from '@/application/use-cases/command-blocks';
import { shellIntegrationCommand } from '@/infrastructure/api/shell-integration';
import { CommandBlocksPanel, type CommandBlocksHandle } from './CommandBlocksPanel';

const useCases = createTerminalUseCases(terminalGateway);
export function TerminalView({ tab, theme, terminalTheme, number, active, visible = active, fillRow = false, onActivate, rightPanel, onTogglePanel }: {
  tab: TerminalTab; theme: Theme; terminalTheme: TerminalThemeId; number?: number; active: boolean; visible?: boolean; fillRow?: boolean; onActivate?: () => void;
  rightPanel: 'sftp' | 'monitor' | 'services' | 'forwarding' | null; onTogglePanel: (panel: 'sftp' | 'monitor' | 'services' | 'forwarding') => void;
}) {
  const { t } = useI18n();
  const terminalPalette = resolveTerminalTheme(terminalTheme, theme);
  const section = useRef<HTMLElement>(null);
  const element = useRef<HTMLDivElement>(null);
  const runtime = useRef<{ terminal: Terminal; fit: () => void; search: SearchAddon; sendCommand: (command: string) => boolean; sendBytes: (bytes: Uint8Array) => boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('正在打开终端…');
  const [searching, setSearching] = useState(false);
  const [toolbarCollapsed, setToolbarCollapsed] = useState(false);
  const [query, setQuery] = useState('');
  const [command, setCommand] = useState('');
  const [commandExpanded, setCommandExpanded] = useState(false);
  const [commandBarCollapsed, setCommandBarCollapsed] = useState(false);
  const [pathCommand, setPathCommand] = useState<QuickCommand | null>(null);
  const [argumentPath, setArgumentPath] = useState('');
  const commandInput = useRef<HTMLTextAreaElement>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; selection: string } | null>(null);
  const [canSend, setCanSend] = useState(false);
  const [hostingActive, setHostingActive] = useState(false);
  const [hostingWarning, setHostingWarning] = useState<string | null>(null);
  const [channelClosed, setChannelClosed] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [showCommandBlocks, setShowCommandBlocks] = useState(false);
  const blockSession = useMemo(() => createCommandBlockSession(tab.id, tab.serverId, crypto.randomUUID()), [tab.id, tab.serverId]);
  const integration = useSyncExternalStore(blockSession.subscribe, () => blockSession.getSnapshot().integration);
  const integrationMessage = useSyncExternalStore(blockSession.subscribe, () => blockSession.getSnapshot().message);
  const runningId = useSyncExternalStore(blockSession.subscribe, () => blockSession.getSnapshot().runningId);
  const [interactiveFallback, setInteractiveFallback] = useState(false);
  const [terminalColumns, setTerminalColumns] = useState(80);
  const blockSearch = useRef<CommandBlocksHandle>(null);
  const blockMode = showCommandBlocks && integration === 'ready' && !interactiveFallback;
  const blockModeRef = useRef(blockMode);
  blockModeRef.current = blockMode;
  const integrationSupported = tab.kind === 'ssh' || (tab.localShell === 'default' && !navigator.userAgent.includes('Windows'));
  const previousIntegration = useRef(integration);
  const activeRef = useRef(active);
  activeRef.current = active;
  const sshStatus = useSshStore((s) => s.sessions[tab.sessionId]?.status);
  const sessionStatus = tab.kind === 'local' ? 'connected' : sshStatus;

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
    if (!element.current) return;
    const container = element.current;
    let disposed = false;
    let ready = false;
    let closed = false;
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    let lastSize = '';
    const info = { sessionId: tab.sessionId, channelId: crypto.randomUUID(), ...(tab.kind === 'local' ? { localShell: tab.localShell ?? 'default' } : {}), ...(tab.kind === 'ssh' && tab.hostedSession ? { hostedSession: tab.hostedSession } : {}) };
    const terminal = new Terminal({
      cursorBlink: true, fontSize: 14, fontFamily: 'Cascadia Code, Consolas, Menlo, monospace', scrollback: 5000,
      allowProposedApi: true, theme: terminalPalette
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
    const fail = (e: unknown) => { if (!disposed) { setError(errorMessage(e)); blockSession.close(errorMessage(e)); } };
    const input = createTerminalInput((bytes) => useCases.write(info, bytes), fail);
    const onData = terminal.onData((data) => { if (ready && !closed) input.push(new TextEncoder().encode(data)); });
    const onBinary = terminal.onBinary((data) => { if (ready && !closed) input.push(Uint8Array.from(data, (char) => char.charCodeAt(0))); });
    const fit = () => {
      if (disposed || !container.clientWidth || !container.clientHeight) return;
      fitAddon.fit();
      setTerminalColumns(terminal.cols);
      const size = `${terminal.cols}:${terminal.rows}`;
      if (!ready || closed || size === lastSize) return;
      lastSize = size;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { void useCases.resize(info, { cols: terminal.cols, rows: terminal.rows }).catch(fail); }, 40);
    };
    runtime.current = { terminal, fit, search, sendCommand: (command) => ready && !closed && input.push(new TextEncoder().encode(`${command}\r`)),
      sendBytes: (bytes) => ready && !closed && input.push(bytes) };
    const bufferChange = terminal.buffer.onBufferChange((buffer) => {
      if (buffer.type === 'alternate') setInteractiveFallback(true);
    });
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    setError(null); setHostingWarning(null); setHostingActive(false); setChannelClosed(false); setStatus('正在打开终端…'); setCanSend(false);
    void useCases.open(info, { cols: terminal.cols, rows: terminal.rows }, (packet) => {
      if (disposed || packet.sessionId !== info.sessionId || packet.channelId !== info.channelId) return;
      if (packet.closed) {
        closed = true; input.dispose(); setCanSend(false); setChannelClosed(true); setHostingActive(false);
        blockSession.close(packet.error ?? '终端连接已关闭');
        setStatus(packet.exitCode === null ? '终端已关闭' : `Shell 已退出（${packet.exitCode}）`);
        if (packet.error) setError(packet.error);
        return;
      }
      const bytes = Uint8Array.from(packet.data);
      const previousRunning = blockSession.getSnapshot().runningId;
      blockSession.push(bytes);
      const snapshot = blockSession.getSnapshot();
      if (snapshot.runningId !== previousRunning) {
        const command = snapshot.blocks.find((block) => block.id === snapshot.runningId)?.command ?? '';
        // This classification only selects the renderer. Lifecycle boundaries
        // always come from OSC events, including for nested SSH and sudo.
        const interactive = /(?:^|[;&|]\s*)(?:(?:command|exec|env)\s+)*(?:sudo|su|ssh|bash|zsh|sh|read|passwd|vim|nvim|vi|nano|top|htop|less|more|tmux|screen|fzf|watch|ranger|mc|python3?|node|irb|mysql|psql|redis-cli|sqlite3)(?:\s|$)/u.test(command.trim());
        setInteractiveFallback(Boolean(snapshot.runningId && interactive));
      }
      terminal.write(bytes, () => {
        if (!disposed) void useCases.acknowledge(info, packet.sequence).catch((e: unknown) => { if (!closed) fail(e); });
      });
    }).then((opened) => {
      if (disposed) { void useCases.close(info).catch(() => {}); return; }
      setHostingWarning(opened.hostingWarning ?? null);
      setHostingActive(Boolean(opened.hostedSession));
      ready = true;
      if (!closed) {
        setStatus('已连接'); setCanSend(true); fit();
        const focused = document.activeElement;
        if (activeRef.current && !blockModeRef.current && !focused?.closest('input, [role="dialog"], [role="alertdialog"], [role="menu"]')) terminal.focus();
      }
    }).catch(fail);
    return () => {
      disposed = true; ready = false;
      if (resizeTimer) clearTimeout(resizeTimer);
      observer.disconnect(); input.dispose(); onData.dispose(); onBinary.dispose(); bufferChange.dispose();
      terminal.element?.remove();
      // xterm schedules viewport initialization during open and still needs its renderer for that task.
      setTimeout(() => terminal.dispose());
      runtime.current = null;
      void useCases.close(info).catch(() => {});
    };
  }, [tab.sessionId, tab.kind, tab.localShell, tab.hostedSession?.tool, tab.hostedSession?.name, generation, blockSession]);

  useEffect(() => {
    if (runtime.current) runtime.current.terminal.options.theme = terminalPalette;
  }, [theme, terminalTheme]);

  useEffect(() => {
    if (!active) return;
    const frame = requestAnimationFrame(() => {
      runtime.current?.fit();
      const focused = document.activeElement;
      if (!blockModeRef.current && !section.current?.contains(focused) && !focused?.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')) runtime.current?.terminal.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);
  useEffect(() => {
    if (previousIntegration.current === 'ready' && integration === 'inactive') {
      setShowCommandBlocks(false);
      setInteractiveFallback(false);
    }
    previousIntegration.current = integration;
  }, [integration]);
  useEffect(() => {
    if (runningId || !interactiveFallback) return;
    setInteractiveFallback(false);
  }, [runningId, interactiveFallback]);
  useEffect(() => {
    if (!active) return;
    const frame = requestAnimationFrame(() => {
      if (blockMode && !runningId) commandInput.current?.focus();
      else if (!blockMode) { runtime.current?.fit(); runtime.current?.terminal.focus(); }
    });
    return () => cancelAnimationFrame(frame);
  }, [blockMode, runningId, active]);
  const enableIntegration = () => {
    if (!canSend || !integrationSupported || integration === 'starting') return;
    blockSession.startIntegration();
    if (!runtime.current?.sendCommand(shellIntegrationCommand(blockSession.token))) blockSession.close('Shell 集成命令未能发送');
  };
  const reconnect = async () => {
    if (tab.kind === 'local') { setGeneration((n) => n + 1); return; }
    if (sessionStatus === 'connected') { setGeneration((n) => n + 1); return; }
    await useSshStore.getState().reconnect(tab.sessionId);
  };
  const find = (previous = false) => {
    if (blockMode) { blockSearch.current?.find(previous); return; }
    if (previous) runtime.current?.search.findPrevious(query); else runtime.current?.search.findNext(query);
  };
  const copySelection = async () => {
    if (!contextMenu?.selection) return;
    try { await clipboard.writeText(contextMenu.selection); }
    catch (e) { setError(errorMessage(e)); }
    setContextMenu(null);
    runtime.current?.terminal.focus();
  };
  const pasteClipboard = async () => {
    const terminal = runtime.current?.terminal;
    if (!terminal || !active || !canSend) return;
    try {
      const text = await clipboard.readText();
      if (activeRef.current && runtime.current?.terminal === terminal && text) terminal.paste(text);
    } catch (e) { setError(errorMessage(e)); }
    setContextMenu(null);
    if (activeRef.current && runtime.current?.terminal === terminal) terminal.focus();
  };
  const pasteSelection = () => {
    const terminal = runtime.current?.terminal;
    if (terminal && active && canSend && contextMenu?.selection) terminal.paste(contextMenu.selection);
    setContextMenu(null);
    terminal?.focus();
  };
  const activate = (event: SyntheticEvent) => {
    // Panel buttons select their terminal on click, after checking which session the panel shows.
    if (!active && !(event.target instanceof Element && event.target.closest('[data-terminal-panel]'))) onActivate?.();
  };
  return <section ref={section} className={`terminal-view${fillRow ? ' fill-row' : ''}`} hidden={!visible} aria-label={`${tab.title} ${t('终端')}`}
    style={{ '--terminal-background': terminalPalette.background, '--terminal-foreground': terminalPalette.foreground } as CSSProperties}
    onFocus={activate} onPointerDownCapture={activate} onKeyDown={(event) => {
      if (blockMode && event.ctrlKey && event.key.toLowerCase() === 'c' && !window.getSelection()?.toString()) {
        event.preventDefault(); blockSession.interrupt(); runtime.current?.sendBytes(Uint8Array.of(3));
      }
    }}>
    {onActivate && <div className="terminal-pane-heading">
      <button className="terminal-pane-title" type="button" title={tab.title} aria-pressed={active}
        onClick={() => runtime.current?.terminal.focus()}>{number && `${number}: `}{tab.title}</button>
      <button className="terminal-pane-toolbar-toggle" type="button" aria-label={t(toolbarCollapsed ? '显示终端工具栏' : '隐藏终端工具栏')} aria-pressed={!toolbarCollapsed} title={t(toolbarCollapsed ? '显示终端工具栏' : '隐藏终端工具栏')} onClick={() => setToolbarCollapsed((collapsed) => !collapsed)}>
        {toolbarCollapsed ? <Eye size={14} /> : <EyeOff size={14} />}
      </button>
    </div>}
    <div className={`terminal-toolbar${toolbarCollapsed ? ' collapsed' : ''}`}>
      {!toolbarCollapsed && <>
      <button onClick={() => void reconnect()}>{t('重连')}</button>
      <button onClick={() => { blockSession.clear(); runtime.current?.terminal.clear(); if (!blockMode) runtime.current?.terminal.focus(); }}>{t('清屏')}</button>
      <button onClick={() => setSearching((s) => !s)}>{t('搜索')}</button>
      <button onClick={() => { setShowCommandBlocks((visible) => !visible); setInteractiveFallback(false); }} aria-pressed={showCommandBlocks}>{t('命令块')}</button>
      <span className="toolbar-spacer" />
      {tab.kind === 'ssh' && sessionStatus === 'connected' && <>
        <button data-terminal-panel className={`tool-toggle ${rightPanel === 'sftp' ? 'active' : ''}`} title={t('远程文件管理（SFTP）')} aria-label={t('文件')} aria-pressed={rightPanel === 'sftp'} onClick={() => onTogglePanel('sftp')}><FolderTree size={14} /><span>{t('文件')}</span></button>
        <button data-terminal-panel className={`tool-toggle ${rightPanel === 'monitor' ? 'active' : ''}`} title={t('服务器监控')} aria-label={t('监控')} aria-pressed={rightPanel === 'monitor'} onClick={() => onTogglePanel('monitor')}><Monitor size={14} /><span>{t('监控')}</span></button>
        <button data-terminal-panel className={`tool-toggle ${rightPanel === 'services' ? 'active' : ''}`} title={t('systemctl 服务管理')} aria-label={t('服务')} aria-pressed={rightPanel === 'services'} onClick={() => onTogglePanel('services')}><Activity size={14} /><span>{t('服务')}</span></button>
        {tab.kind === 'ssh' && <button data-terminal-panel className={`tool-toggle ${rightPanel === 'forwarding' ? 'active' : ''}`} title={t('端口转发')} aria-label={t('端口转发')} aria-pressed={rightPanel === 'forwarding'} onClick={() => onTogglePanel('forwarding')}><ArrowDownUp size={14} /><span>{t('转发')}</span></button>}
      </>}
      {status !== '已连接' && <small>{t(status)}</small>}
      {tab.kind === 'ssh' && tab.hostedSession && (hostingActive || (channelClosed && !hostingWarning)) && <small className="terminal-hosted-session">{t('托管会话')} {tab.hostedSession.name} · {tab.hostedSession.tool}</small>}
      {tab.kind === 'ssh' && hostingWarning && <small className="terminal-hosting-warning" role="alert">{t(hostingWarning)}</small>}
      {tab.kind === 'ssh' && tab.hostedSession && !hostingWarning && sessionStatus === 'connected' && canSend && <button className="tool-toggle" title={t('分离托管会话，保持远端任务运行')} onClick={() => {
        const detach = tab.hostedSession?.tool === 'tmux' ? Uint8Array.of(2, 100) : Uint8Array.of(1, 100);
        if (runtime.current?.sendBytes(detach)) setStatus('正在分离');
      }}><Unplug size={14} /><span>{t('分离托管会话')}</span></button>}
      {tab.kind === 'ssh' && tab.hostedSession && sessionStatus === 'connected' && channelClosed && <button className="tool-toggle" onClick={() => setGeneration((value) => value + 1)}>{t('重新接入托管会话')}</button>}
      {tab.kind === 'local'
        ? <button className="tool-toggle" onClick={() => useTerminalStore.getState().remove(tab.id)}><Unplug size={14} /><span>{t('关闭终端')}</span></button>
        : <button className="tool-toggle" disabled={disconnecting} onClick={() => {
          setDisconnecting(true);
          void useSshStore.getState().disconnect(tab.sessionId).then((disconnected) => {
            const terminals = useTerminalStore.getState();
            if (disconnected && terminals.tabs.some((item) => item.id === tab.id && item.sessionId === tab.sessionId)) terminals.remove(tab.id);
            else if (!disconnected) setError(useSshStore.getState().error);
          }).finally(() => setDisconnecting(false));
        }}><Unplug size={14} /><span>{t('断开 SSH')}</span></button>}
      </>}
    </div>
    {searching && <div className="terminal-search"><input autoFocus aria-label={t('搜索终端输出')} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey); } if (e.key === 'Escape') { setSearching(false); runtime.current?.terminal.focus(); } }} placeholder={t('搜索终端输出')} /><button onClick={() => find(true)}>{t('上一个')}</button><button onClick={() => find()}>{t('下一个')}</button><button onClick={() => { setSearching(false); runtime.current?.search.clearDecorations(); runtime.current?.terminal.focus(); }}>{t('关闭')}</button></div>}
    {showCommandBlocks && integration !== 'ready' && <div className="shell-integration-notice" role="status">
      <span>{t(integrationMessage ?? (integrationSupported ? '请在空闲的 Bash/Zsh 提示符下启用集成。子 Shell 继承当前目录和导出的环境变量，输入 exit 返回。' : '此本地 Shell 暂不支持命令块集成，可继续使用实时终端。'))}</span>
      {integrationSupported && <button disabled={!canSend || integration === 'starting'} onClick={enableIntegration}>{t(integration === 'starting' ? '正在启用…' : '启用 Shell 集成')}</button>}
    </div>}
    {showCommandBlocks && interactiveFallback && <div className="shell-integration-notice"><span>{t('交互程序正在使用实时终端，结束后返回命令块。')}</span></div>}
    {error && <div className="terminal-error" role="alert">{error}</div>}
    <div className="terminal-body">
    <div className={`terminal-surface${blockMode ? ' obscured' : ''}`} aria-hidden={blockMode} onContextMenu={(event) => {
      event.preventDefault(); event.stopPropagation();
      setContextMenu({ x: Math.max(8, Math.min(event.clientX, window.innerWidth - 176)), y: Math.max(8, Math.min(event.clientY, window.innerHeight - 116)), selection: runtime.current?.terminal.getSelection() ?? '' });
    }}><div ref={element} className="xterm-container" /></div>
    {blockMode && <CommandBlocksPanel session={blockSession} palette={terminalPalette} cols={terminalColumns} query={searching ? query : ''} searchRef={blockSearch}
      connected={canSend} onError={(error) => setError(errorMessage(error))} onTraditional={() => setShowCommandBlocks(false)}
      onInterrupt={() => { blockSession.interrupt(); runtime.current?.sendBytes(Uint8Array.of(3)); }} onExecute={(value) => { if (runtime.current?.sendCommand(value)) commandInput.current?.focus(); }} />}
    </div>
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
    <form className={`terminal-command${commandExpanded ? ' expanded' : ''}${commandBarCollapsed ? ' collapsed' : ''}`} aria-label={t('发送终端命令')} onSubmit={(event) => {
      event.preventDefault();
      if (active && canSend && command.trim()) {
        if (blockMode && runningId) return;
        if (!runtime.current?.sendCommand(command)) return;
        setCommand(''); event.currentTarget.querySelector('textarea')?.focus();
      }
    }}>
      <button className="terminal-command-collapse" type="button" aria-label={t(commandBarCollapsed ? '展开命令输入栏' : '收起命令输入栏')} aria-expanded={!commandBarCollapsed} title={t(commandBarCollapsed ? '展开' : '收起')} onClick={() => setCommandBarCollapsed((collapsed) => !collapsed)}>
        {commandBarCollapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
      </button>
      <button className="terminal-quick-command" type="button" aria-label={t('快捷指令')} onClick={() => void windowApi.openQuickCommands('use', tab.serverId)}>{t('快捷指令')}</button>
      <button className="terminal-command-expand" type="button" aria-label={t(commandExpanded ? '收起命令编辑框' : '展开命令编辑框')} aria-expanded={commandExpanded} title={t(commandExpanded ? '收起' : '展开')} onClick={() => setCommandExpanded((expanded) => !expanded)}>
        {commandExpanded ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
      </button>
      <textarea ref={commandInput} aria-label={t('终端命令')} placeholder={t(commandExpanded ? '输入多行命令，Ctrl+Enter 发送' : '输入命令，按 Enter 发送到当前终端')} value={command} disabled={!canSend || integration === 'starting' || (blockMode && Boolean(runningId))} autoComplete="off" spellCheck={false} rows={commandExpanded ? 5 : 1}
        onChange={(event) => setCommand(event.target.value)} onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) { event.preventDefault(); return; }
          if (event.ctrlKey || event.metaKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); return; }
          if (!commandExpanded) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
        }} />
      <button type="submit" disabled={!canSend || integration === 'starting' || !command.trim() || (blockMode && Boolean(runningId))}>{t('发送')}</button>
    </form>
  </section>;
}
