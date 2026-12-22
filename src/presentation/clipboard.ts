import { createClipboardUseCases } from '@/application/use-cases/clipboard';
import { clipboardGateway } from '@/infrastructure/api/clipboard-api';

export const clipboard = createClipboardUseCases(clipboardGateway);
