import { memo, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore, type Ref, type ReactNode } from 'react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { SearchAddon } from '@xterm/addon-search';
import { Check, ChevronDown, ChevronRight, Copy, Download, LoaderCircle, Play, Square, TerminalSquare, X } from 'lucide-react';
import type { TerminalCommandBlock } from '@/domain/entities/terminal';
import { terminalPlainText, type CommandBlockSession } from '@/application/use-cases/command-blocks';
import { useI18n } from '@/presentation/i18n';
import { clipboard } from '@/presentation/clipboard';
import { isDesktop } from '@/infrastructure/api/ssh-api';
import { exportTerminalText } from '@/infrastructure/api/terminal-api';

export interface CommandBlocksHandle { find: (previous?: boolean) => void }
interface Match { blockId: string; outputIndex: number | null }

export function CommandBlocksPanel({ session, palette, cols, query, searchRef, onExecute, onTraditional, onInterrupt, onError, connected }: {
  session: CommandBlockSession; palette: ITheme; cols: number; query: string; searchRef: Ref<CommandBlocksHandle>;
  onExecute: (command: string) => void; onTraditional: () => void; onInterrupt: () => void; onError: (error: unknown) => void; connected: boolean;
}) {
  const { t } = useI18n();
  const { blocks, runningId } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const container = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [selectedMatch, setSelectedMatch] = useState(-1);
  const [searchVersion, setSearchVersion] = useState(0);
  const [indexedBlocks, setIndexedBlocks] = useState(blocks);
  useEffect(() => {
    const timer = setTimeout(() => setIndexedBlocks(blocks), 120);
    return () => clearTimeout(timer);
  }, [blocks]);
  const matches = useMemo(() => {
    if (!query) return [];
    const result: Match[] = [];
    const needle = query.toLocaleLowerCase();
    for (const block of indexedBlocks) {
      for (const field of ['command', 'output'] as const) {
        const text = (field === 'command' ? block.command : terminalPlainText(block.output)).toLocaleLowerCase();
        let index = text.indexOf(needle);
        let outputIndex = 0;
        while (index >= 0 && result.length < 10000) {
          result.push({ blockId: block.id, outputIndex: field === 'output' ? outputIndex++ : null });
          index = text.indexOf(needle, index + needle.length);
        }
      }
    }
    return result;
  }, [indexedBlocks, query]);
  useEffect(() => { setSelectedMatch(-1); }, [query]);
  const match = matches[selectedMatch];
  useImperativeHandle(searchRef, () => ({ find: (previous = false) => {
    if (!matches.length) return;
    const index = selectedMatch < 0
      ? previous ? matches.length - 1 : 0
      : (selectedMatch + (previous ? -1 : 1) + matches.length) % matches.length;
    const next = matches[index];
    const block = blocks.find((item) => item.id === next.blockId);
    if (block?.collapsed && next.outputIndex !== null) session.toggleCollapsed(block.id);
    following.current = false;
    setSelectedMatch(index); setSearchVersion((value) => value + 1);
  } }), [blocks, matches, selectedMatch, session]);
  useEffect(() => {
    if (match) container.current?.querySelector(`[data-block-id="${match.blockId}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [match?.blockId, searchVersion]);
  useEffect(() => {
    if (following.current && container.current) container.current.scrollTop = container.current.scrollHeight;
  }, [blocks]);
  const copy = (text: string) => { void clipboard.writeText(text).catch(onError); };
  const exportBlocks = async () => {
    const text = blocks.map((block) => `$ ${block.command}\n${terminalPlainText(block.output)}`).join('\n\n');
    if (isDesktop()) {
      await exportTerminalText('oneshell-command-blocks.txt', text);
      return;
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'oneshell-command-blocks.txt';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <section className="command-blocks-view" aria-label={t('命令块')}>
    <div className="command-blocks-heading"><span>{t('命令块')} · {blocks.length}</span>{query && <span role="status">{matches.length ? `${selectedMatch + 1} / ${matches.length}` : t('无匹配结果')}</span>}<span className="toolbar-spacer" />
      <button onClick={() => void exportBlocks().catch(onError)} disabled={!blocks.length}><Download size={13} />{t('导出')}</button>
      <button onClick={() => session.clear()} disabled={!blocks.some((block) => block.id !== runningId)}>{t('清空')}</button>
      <button onClick={onTraditional}><TerminalSquare size={13} />{t('实时终端')}</button>
    </div>
    <div ref={container} className="command-blocks-scroll" onScroll={() => {
      const element = container.current;
      if (element) following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60;
    }}>
      {!blocks.length && <div className="command-blocks-empty">{t('执行命令后，将在这里显示独立的命令和输出。')}</div>}
      {blocks.map((block) => <CommandBlock key={block.id} block={block} palette={palette} cols={cols} query={query}
        selected={match?.blockId === block.id} outputMatch={match?.blockId === block.id ? match.outputIndex : null} searchVersion={searchVersion}
        onToggle={() => session.toggleCollapsed(block.id)} onCopy={copy} onExecute={onExecute} onTraditional={onTraditional} onInterrupt={onInterrupt}
        canExecute={connected && !runningId} />)}
    </div>
  </section>;
}

function CommandBlock({ block, palette, cols, query, selected, outputMatch, searchVersion, onToggle, onCopy, onExecute, onTraditional, onInterrupt, canExecute }: {
  block: TerminalCommandBlock; palette: ITheme; cols: number; query: string; selected: boolean; outputMatch: number | null; searchVersion: number;
  onToggle: () => void; onCopy: (text: string) => void; onExecute: (command: string) => void; onTraditional: () => void; onInterrupt: () => void; canExecute: boolean;
}) {
  const { t } = useI18n();
  const [elapsed, setElapsed] = useState(0);
  const running = block.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setElapsed(Date.now() - block.startedAt), 250);
    return () => clearInterval(timer);
  }, [running, block.startedAt]);
  const duration = block.duration ?? elapsed;
  const stateLabel = running ? t('执行中') : block.interruption ? t('已中断') : block.status === 'success' ? t('执行成功') : t('执行失败');
  return <article data-block-id={block.id} className={`command-block ${block.status}${selected ? ' search-selected' : ''}`}>
    <header className="command-block-header">
      <button className="command-block-collapse" aria-label={t(block.collapsed ? '展开输出' : '折叠输出')} aria-expanded={!block.collapsed} onClick={onToggle}>{block.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}</button>
      <span className="command-block-prompt" aria-hidden="true">❯</span><code>{highlight(block.command, query)}</code>
      <span className={`command-block-status ${block.status}`} title={stateLabel}>{running ? <LoaderCircle size={13} className="command-block-spinner" /> : block.status === 'success' ? <Check size={13} /> : <X size={13} />}<span>{stateLabel}</span></span>
      <time title={`${new Date(block.startedAt).toLocaleString()}${block.endedAt ? ` — ${new Date(block.endedAt).toLocaleString()}` : ''}`}>{(duration / 1000).toFixed(1)}s</time>
    </header>
    <div className="command-block-actions">
      <button title={t('复制命令')} aria-label={t('复制命令')} onClick={() => onCopy(block.command)}><Copy size={13} />{t('命令')}</button>
      <button title={t('复制输出')} aria-label={t('复制输出')} onClick={() => onCopy(terminalPlainText(block.output))}><Copy size={13} />{t('输出')}</button>
      <button title={t('复制整个命令块')} aria-label={t('复制整个命令块')} onClick={() => onCopy(`$ ${block.command}\n${terminalPlainText(block.output)}`)}><Copy size={13} />{t('全部')}</button>
      <button disabled={!canExecute} title={t('重新执行命令')} aria-label={t('重新执行命令')} onClick={() => onExecute(block.command)}><Play size={13} />{t('重新执行')}</button>
      {running && <><button onClick={onInterrupt}><Square size={12} />Ctrl+C</button><button onClick={onTraditional}><TerminalSquare size={13} />{t('交互输入')}</button></>}
    </div>
    {!block.collapsed && <BlockOutput output={block.output} palette={palette} cols={cols} query={query} selected={selected} matchIndex={outputMatch} searchVersion={searchVersion} />}
    <footer className="command-block-footer"><time dateTime={new Date(block.startedAt).toISOString()}>{new Date(block.startedAt).toLocaleTimeString()}</time><span>{block.endedAt && new Date(block.endedAt).toLocaleTimeString()}</span>{block.exitCode !== null && <span>exit {block.exitCode}</span>}{block.interruption && <span>{t(block.interruption)}</span>}{block.truncated && <span>{t('输出已达到 2 Mi 字符上限，后续内容可在实时终端查看。')}</span>}</footer>
  </article>;
}

function highlight(value: string, query: string): ReactNode {
  if (!query) return value;
  const result: ReactNode[] = [];
  const lower = value.toLocaleLowerCase();
  let offset = 0;
  let match = lower.indexOf(query.toLocaleLowerCase());
  while (match >= 0) {
    result.push(value.slice(offset, match), <mark key={match}>{value.slice(match, match + query.length)}</mark>);
    offset = match + query.length;
    match = lower.indexOf(query.toLocaleLowerCase(), offset);
  }
  result.push(value.slice(offset));
  return result;
}

// Read-only xterms never contact the PTY. Offscreen renderers are disposed.
const BlockOutput = memo(function BlockOutput({ output, palette, cols, query, selected, matchIndex, searchVersion }: {
  output: string; palette: ITheme; cols: number; query: string; selected: boolean; matchIndex: number | null; searchVersion: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const runtime = useRef<{ terminal: Terminal; search: SearchAddon; written: number } | null>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '200px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || !host.current) return;
    const terminal = new Terminal({ cols: Math.max(2, cols), rows: 1, scrollback: 10000, fontSize: 13, lineHeight: 1.4,
      fontFamily: 'Cascadia Code, Consolas, Menlo, monospace', disableStdin: true, cursorBlink: false, allowProposedApi: true, theme: palette });
    const search = new SearchAddon({ highlightLimit: 1000 });
    terminal.loadAddon(search); terminal.open(host.current);
    runtime.current = { terminal, search, written: 0 };
    const resize = terminal.onWriteParsed(() => {
      const lines = Math.min(20, Math.max(1, terminal.buffer.active.baseY + terminal.buffer.active.cursorY + 1));
      if (terminal.rows !== lines) terminal.resize(terminal.cols, lines);
      if (host.current) host.current.style.height = `${Math.ceil(lines * 13 * 1.4) + 4}px`;
    });
    return () => { resize.dispose(); runtime.current = null; terminal.element?.remove(); setTimeout(() => terminal.dispose()); };
  }, [visible]);
  useEffect(() => {
    const state = runtime.current;
    if (!state) return;
    state.terminal.options.theme = palette;
    if (state.terminal.cols !== cols) state.terminal.resize(Math.max(2, cols), state.terminal.rows);
    const suffix = output.slice(state.written);
    state.written = output.length;
    if (suffix) state.terminal.write(suffix);
  }, [output, palette, cols, visible]);
  useEffect(() => {
    const state = runtime.current;
    if (!state) return;
    state.terminal.write('', () => {
      state.search.clearDecorations();
      if (!query) return;
      state.terminal.scrollToTop(); state.terminal.clearSelection();
      const options = { decorations: { matchBackground: '#695529', matchOverviewRuler: '#e5c365', activeMatchBackground: '#86691e', activeMatchColorOverviewRuler: '#ffe59a' } };
      state.search.findNext(query, options);
      if (selected && matchIndex !== null) for (let index = 0; index < Math.min(matchIndex, 1000); index += 1) state.search.findNext(query, options);
    });
  }, [query, selected, matchIndex, searchVersion, visible]);
  return <div ref={host} className="command-block-output" aria-label="命令输出" style={{ height: 23 }} />;
});
