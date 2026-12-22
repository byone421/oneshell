import type { CommandBlockSnapshot, TerminalCommandBlock } from '@/domain/entities/terminal';

const blockLimit = 200;
const outputLimit = 2 * 1024 * 1024;
const totalOutputLimit = 8 * 1024 * 1024;
const maxCommandBytes = 64 * 1024;
const controlLimit = maxCommandBytes * 2 + 256;

export function terminalPlainText(output: string): string {
  return output
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/gu, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, '')
    .replace(/\x1b[ -/]*[@-_]/gu, '')
    .replace(/\r\n/gu, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/gu, '');
}

// Only nonce-scoped OSC messages are lifecycle events. Prompt text, newlines,
// input keystrokes and output silence never determine command boundaries.
export function createCommandBlockSession(terminalTabId: string, serverId: string, token: string, now = Date.now) {
  let snapshot: CommandBlockSnapshot = { blocks: [], integration: 'inactive', message: null, shell: null, runningId: null };
  const listeners = new Set<() => void>();
  const decoder = new TextDecoder();
  const prefix = `\x1b]6973;${token};`;
  let pending = '';
  let rawOutput = '';
  let running: TerminalCommandBlock | null = null;
  let interrupted = false;
  let outputTimer: ReturnType<typeof setTimeout> | undefined;
  let startingTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const publish = (next: Partial<CommandBlockSnapshot>) => {
    if (disposed) return;
    snapshot = { ...snapshot, ...next };
    listeners.forEach((listener) => listener());
  };
  const flush = () => {
    if (outputTimer) clearTimeout(outputTimer);
    outputTimer = undefined;
    if (!running || (!rawOutput && !running.truncated)) return;
    running = { ...running, output: running.output + rawOutput };
    rawOutput = '';
    publish({ blocks: snapshot.blocks.map((block) => block.id === running?.id ? running : block) });
  };
  const finish = (exitCode: number | null, interruption: string | null = null) => {
    if (!running) return;
    flush();
    const endedAt = now();
    const completed: TerminalCommandBlock = {
      ...running, endedAt, duration: Math.max(0, endedAt - running.startedAt), exitCode, interruption,
      status: exitCode === 0 && !interruption ? 'success' : 'failed'
    };
    running = null;
    publish({ blocks: snapshot.blocks.map((block) => block.id === completed.id ? completed : block), runningId: null });
  };
  const append = (data: string) => {
    if (!running || !data || disposed) return;
    const remaining = outputLimit - running.output.length - rawOutput.length;
    if (remaining > 0) rawOutput += data.slice(0, remaining);
    if (data.length > remaining) running = { ...running, truncated: true };
    if (!outputTimer) outputTimer = setTimeout(flush, 50);
  };
  const handle = (event: string) => {
    const separator = event.indexOf(';');
    const type = separator < 0 ? event : event.slice(0, separator);
    const value = separator < 0 ? '' : event.slice(separator + 1);
    if (type === 'ready' && ['bash', 'zsh'].includes(value)) {
      if (startingTimer) clearTimeout(startingTimer);
      finish(null, 'Shell 集成已重新初始化');
      publish({ integration: 'ready', shell: value, message: null });
    } else if (type === 'start' && snapshot.integration === 'ready') {
      if (value.length > maxCommandBytes * 2 || !/^(?:[0-9a-f]{2})+$/iu.test(value)) return;
      const bytes = Uint8Array.from(value.match(/../gu) ?? [], (hex) => Number.parseInt(hex, 16));
      const command = new TextDecoder().decode(bytes);
      finish(null, '上一条命令缺少结束事件');
      interrupted = false;
      running = {
        id: crypto.randomUUID(), terminalTabId, serverId, command, output: '', startedAt: now(), endedAt: null,
        duration: null, status: 'running', exitCode: null, collapsed: false, truncated: false, interruption: null
      };
      const blocks = [...snapshot.blocks, running];
      let total = blocks.reduce((sum, block) => sum + block.output.length, 0);
      while (blocks.length > blockLimit || (total > totalOutputLimit && blocks.length > 1)) total -= blocks.shift()!.output.length;
      publish({ blocks, runningId: running.id });
    } else if (type === 'end' && /^\d{1,3}$/u.test(value) && Number(value) <= 255) {
      finish(Number(value), interrupted ? '命令由 Ctrl+C 中断' : null);
    } else if (type === 'unsupported') {
      if (startingTimer) clearTimeout(startingTimer);
      publish({ integration: 'unsupported', message: '当前 Shell 不支持命令块集成，请使用 Bash 4.4+ 或 Zsh。' });
    } else if (type === 'disabled') {
      finish(/^\d{1,3}$/u.test(value) ? Number(value) : null);
      if (snapshot.integration !== 'unsupported') publish({ integration: 'inactive', shell: null, message: '已返回原 Shell。' });
    }
  };
  const consume = (text: string) => {
    pending += text;
    while (pending) {
      const start = pending.indexOf(prefix);
      if (start < 0) {
        // Retain a possible fragmented prefix, passing every other byte through.
        let overlap = Math.min(prefix.length - 1, pending.length);
        while (overlap && !prefix.startsWith(pending.slice(-overlap))) overlap -= 1;
        append(pending.slice(0, pending.length - overlap));
        pending = overlap ? pending.slice(-overlap) : '';
        break;
      }
      append(pending.slice(0, start));
      pending = pending.slice(start);
      const bell = pending.indexOf('\x07', prefix.length);
      const st = pending.indexOf('\x1b\\', prefix.length);
      const end = bell < 0 ? st : st < 0 ? bell : Math.min(bell, st);
      if (end < 0) {
        if (pending.length > controlLimit) { append(pending); pending = ''; }
        break;
      }
      const event = pending.slice(prefix.length, end);
      pending = pending.slice(end + (end === st ? 2 : 1));
      handle(event);
    }
  };
  return {
    token,
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    push: (bytes: Uint8Array) => { if (!disposed) consume(decoder.decode(bytes, { stream: true })); },
    startIntegration() {
      publish({ integration: 'starting', message: null });
      startingTimer = setTimeout(() => publish({ integration: 'unsupported', message: '尚未收到 Shell 集成确认，请在实时终端检查 Shell 和启动信息。' }), 10000);
    },
    interrupt() { interrupted = true; },
    toggleCollapsed(id: string) {
      publish({ blocks: snapshot.blocks.map((block) => block.id === id ? { ...block, collapsed: !block.collapsed } : block) });
      if (running?.id === id) running = { ...running, collapsed: !running.collapsed };
    },
    clear() { publish({ blocks: snapshot.blocks.filter((block) => block.id === running?.id) }); },
    close(reason: string) {
      consume(decoder.decode());
      append(pending); pending = '';
      finish(null, reason);
      if (startingTimer) clearTimeout(startingTimer);
      publish({ integration: 'closed', shell: null, message: reason });
    },
    dispose() {
      finish(null, '终端已关闭');
      disposed = true;
      if (outputTimer) clearTimeout(outputTimer);
      if (startingTimer) clearTimeout(startingTimer);
      listeners.clear();
    }
  };
}

export type CommandBlockSession = ReturnType<typeof createCommandBlockSession>;
