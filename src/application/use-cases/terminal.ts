import type { RemoteSessionHost, TerminalGateway, TerminalInfo, TerminalSize } from '@/domain/entities/terminal';

export function createTerminalUseCases(gateway: TerminalGateway) {
  return {
    open: (info: TerminalInfo, size: TerminalSize, onPacket: Parameters<TerminalGateway['open']>[2]) => {
      if (info.hostedSession && !/^[A-Za-z0-9_.-]{1,64}$/.test(info.hostedSession.name)) {
        throw new Error('托管会话名只能包含字母、数字、点、下划线和连字符，长度不超过 64 个字符。');
      }
      return gateway.open(info, size, onPacket);
    },
    write: (info: TerminalInfo, bytes: Uint8Array) => gateway.write(info, bytes),
    resize: (info: TerminalInfo, size: TerminalSize) => gateway.resize(info, size),
    acknowledge: (info: TerminalInfo, sequence: number) => gateway.acknowledge(info, sequence),
    close: (info: TerminalInfo) => gateway.close(info)
  };
}

// Input is batched and serialized so rapid typing/paste cannot reorder IPC writes.
export function createTerminalInput(send: (bytes: Uint8Array) => Promise<void>, onError: (error: unknown) => void) {
  let queue = new Uint8Array();
  let pending = 0;
  let running = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = async () => {
    timer = undefined;
    if (running || stopped) return;
    running = true;
    try {
      while (queue.length && !stopped) {
        const bytes = queue.slice(0, 16384);
        queue = queue.slice(bytes.length);
        await send(bytes);
        pending -= bytes.length;
      }
    } catch (error) { stopped = true; queue = new Uint8Array(); onError(error); }
    finally { running = false; }
  };
  return {
    push(bytes: Uint8Array) {
      if (stopped) return false;
      if (pending + bytes.length > 262144) {
        onError(new Error('输入队列已满，本次输入未发送。请等待远端处理后再粘贴。'));
        return false;
      }
      const next = new Uint8Array(queue.length + bytes.length);
      next.set(queue); next.set(bytes, queue.length); queue = next;
      pending += bytes.length;
      if (!running && !timer) timer = setTimeout(() => void flush(), 8);
      return true;
    },
    dispose() { stopped = true; queue = new Uint8Array(); if (timer) clearTimeout(timer); }
  };
}
