import { Channel, invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { TerminalGateway, TerminalPacket } from '@/domain/entities/terminal';
import { isDesktop } from './ssh-api';

export const terminalGateway: TerminalGateway = {
  async open(info, size, onPacket) {
    if (!isDesktop()) throw new Error('终端连接需要桌面版。');
    const output = new Channel<TerminalPacket>();
    output.onmessage = onPacket;
    return invoke('terminal_open', { ...info, size, output });
  },
  write: (info, data) => invoke('terminal_write', { ...info, bytes: Array.from(data) }),
  resize: (info, size) => invoke('terminal_resize', { ...info, size }),
  acknowledge: (info, sequence) => invoke('terminal_ack', { ...info, sequence }),
  close: (info) => invoke('terminal_close', { ...info })
};

export async function toggleFullscreen() {
  if (isDesktop()) {
    const appWindow = getCurrentWindow();
    await appWindow.setFullscreen(!await appWindow.isFullscreen());
  } else if (document.fullscreenElement) await document.exitFullscreen();
  else await document.documentElement.requestFullscreen();
}
