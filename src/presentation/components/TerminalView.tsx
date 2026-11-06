import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import '@xterm/xterm/css/xterm.css';
import type { TerminalTab } from '@/domain/entities/terminal';
import { createTerminalInput, createTerminalUseCases } from '@/application/use-cases/terminal';
import { terminalGateway } from '@/infrastructure/api/terminal-api';
import { errorMessage } from '@/infrastructure/api/ssh-api';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { useTerminalStore } from '@/presentation/stores/terminal-store';

const useCases = createTerminalUseCases(terminalGateway);
export function TerminalView({ tab, active }: { tab: TerminalTab; active: boolean }) {
  const element = useRef<HTMLDivElement>(null);
  const runtime = useRef<{ terminal: Terminal; fit: () => void; search: SearchAddon; sendCommand: (command: string) => boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('正在打开终端…');
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [command, setCommand] = useState('');
  const [canSend, setCanSend] = useState(false);
  const [generation, setGeneration] = useState(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const sessionStatus = useSshStore((s) => s.sessions[tab.sessionId]?.status);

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
  return <section className="terminal-view" hidden={!active} aria-label={`${tab.title} 终端`}>
    <div className="terminal-toolbar">
      <button onClick={() => void reconnect()}>重连</button>
      <button onClick={() => { runtime.current?.terminal.clear(); runtime.current?.terminal.focus(); }}>清屏</button>
      <button onClick={() => setSearching((s) => !s)}>搜索</button>
      <span className="toolbar-spacer" /><small>{status}</small>
      <button onClick={() => void useSshStore.getState().disconnect(tab.sessionId)}>断开 SSH</button>
    </div>
    {searching && <div className="terminal-search"><input autoFocus aria-label="搜索终端输出" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey); } if (e.key === 'Escape') { setSearching(false); runtime.current?.terminal.focus(); } }} placeholder="搜索终端输出" /><button onClick={() => find(true)}>上一个</button><button onClick={() => find()}>下一个</button><button onClick={() => { setSearching(false); runtime.current?.search.clearDecorations(); runtime.current?.terminal.focus(); }}>关闭</button></div>}
    {error && <div className="terminal-error" role="alert">{error}</div>}
    <div className="terminal-surface"><div ref={element} className="xterm-container" /></div>
    <form className="terminal-command" aria-label="发送终端命令" onSubmit={(event) => {
      event.preventDefault();
      if (active && canSend && command.trim() && runtime.current?.sendCommand(command)) {
        setCommand(''); event.currentTarget.querySelector('input')?.focus();
      }
    }}>
      <span aria-hidden="true">›</span>
      <input aria-label="终端命令" placeholder="输入命令，按 Enter 发送到当前终端" value={command} disabled={!canSend} autoComplete="off" spellCheck={false}
        onChange={(event) => setCommand(event.target.value)} onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault();
        }} />
      <button type="submit" disabled={!canSend || !command.trim()}>发送</button>
    </form>
  </section>;
}
