import { create } from 'zustand';
import { renderQuickCommand } from '@/application/use-cases/quick-commands';

export interface QuickCommand {
  id: string;
  name: string;
  group: string;
  command: string;
  serverId: string | null;
  promptForPath?: boolean;
  path?: string;
  args?: string;
}

function readCommands(): QuickCommand[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem('oneshell-quick-commands') ?? '[]');
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'string' && typeof (item as Record<string, unknown>).name === 'string').map((item) => ({
      id: item.id as string, name: item.name as string, group: typeof item.group === 'string' ? item.group : '',
      command: typeof item.command === 'string' ? item.command : renderQuickCommand(typeof item.path === 'string' ? item.path : '', typeof item.args === 'string' ? item.args : ''),
      serverId: typeof item.serverId === 'string' ? item.serverId : null,
      ...(item.promptForPath === true ? { promptForPath: true, path: typeof item.path === 'string' ? item.path : '', args: typeof item.args === 'string' ? item.args : '' } : {})
    }));
  } catch { return []; }
}

export const useQuickCommandStore = create<{ commands: QuickCommand[]; save: (command: QuickCommand) => void; remove: (id: string) => void }>((set) => ({
  commands: readCommands(),
  save(command) {
    set((state) => {
      const commands = state.commands.some((item) => item.id === command.id)
        ? state.commands.map((item) => item.id === command.id ? command : item)
        : [...state.commands, command];
      localStorage.setItem('oneshell-quick-commands', JSON.stringify(commands));
      return { commands };
    });
  },
  remove(id) {
    set((state) => {
      const commands = state.commands.filter((item) => item.id !== id);
      localStorage.setItem('oneshell-quick-commands', JSON.stringify(commands));
      return { commands };
    });
  }
}));

window.addEventListener('storage', (event) => {
  if (event.key !== 'oneshell-quick-commands') return;
  useQuickCommandStore.setState({ commands: readCommands() });
});
