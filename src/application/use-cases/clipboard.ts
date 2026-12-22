import type { ClipboardGateway } from '@/domain/entities/clipboard';

export function createClipboardUseCases(gateway: ClipboardGateway) {
  return {
    readText: () => gateway.readText(),
    writeText: (text: string) => gateway.writeText(text)
  };
}
