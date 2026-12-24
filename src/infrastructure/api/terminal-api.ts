import { Channel, invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { TerminalGateway, TerminalOpenResult, TerminalPacket } from '@/domain/entities/terminal';
import { isDesktop } from './ssh-api';

export const terminalGateway: TerminalGateway = {
  async open(info, size, onPacket) {
    if (!isDesktop()) throw new Error('终端连接需要桌面版。');
    const output = new Channel<TerminalPacket>();
    output.onmessage = onPacket;
    const { localShell, hostedSession, ...terminalInfo } = info;
    const result = await invoke<TerminalOpenResult>(localShell ? 'local_terminal_open' : 'terminal_open', { ...terminalInfo, size, output, ...(localShell ? { shell: localShell } : {}), ...(!localShell && hostedSession ? { hostedSession } : {}) });
    return result;
  },
  write: (info, data) => { const { localShell, ...terminalInfo } = info; return invoke(localShell ? 'local_terminal_write' : 'terminal_write', { ...terminalInfo, bytes: Array.from(data) }); },
  resize: (info, size) => { const { localShell, ...terminalInfo } = info; return invoke(localShell ? 'local_terminal_resize' : 'terminal_resize', { ...terminalInfo, size }); },
  acknowledge: (info, sequence) => { const { localShell, ...terminalInfo } = info; return invoke(localShell ? 'local_terminal_ack' : 'terminal_ack', { ...terminalInfo, sequence }); },
  close: (info) => { const { localShell, ...terminalInfo } = info; return invoke(localShell ? 'local_terminal_close' : 'terminal_close', { ...terminalInfo }); }
};

export async function exportTerminalText(fileName: string, contents: string) {
  if (!isDesktop()) throw new Error('文件导出需要桌面版 OneShell。');
  return invoke<boolean>('terminal_export_text', { fileName, contents });
}

export async function toggleFullscreen() {
  if (isDesktop()) {
    const appWindow = getCurrentWindow();
    await appWindow.setFullscreen(!await appWindow.isFullscreen());
  } else if (document.fullscreenElement) await document.exitFullscreen();
  else await document.documentElement.requestFullscreen();
}
