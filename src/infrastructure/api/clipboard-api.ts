import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager';
import type { ClipboardGateway } from '@/domain/entities/clipboard';
import { isDesktop } from './ssh-api';

export const clipboardGateway: ClipboardGateway = {
  async readText() {
    if (isDesktop()) return readText();
    return navigator.clipboard.readText();
  },
  async writeText(text) {
    if (isDesktop()) return writeText(text);
    return navigator.clipboard.writeText(text);
  }
};
