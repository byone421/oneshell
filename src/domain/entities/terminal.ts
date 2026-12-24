export interface TerminalSize { cols: number; rows: number }
export type RemoteSessionHostTool = 'tmux' | 'screen';
export interface RemoteSessionHost { tool: RemoteSessionHostTool; name: string }
export interface TerminalInfo { sessionId: string; channelId: string; localShell?: 'cmd' | 'powerShell' | 'default'; hostedSession?: RemoteSessionHost }
export interface TerminalOpenResult extends TerminalInfo { hostingWarning?: string | null }
export interface TerminalPacket extends TerminalInfo {
  sequence: number;
  data: number[];
  closed: boolean;
  exitCode: number | null;
  error: string | null;
}
export interface TerminalGateway {
  open(info: TerminalInfo, size: TerminalSize, onPacket: (packet: TerminalPacket) => void): Promise<TerminalOpenResult>;
  write(info: TerminalInfo, data: Uint8Array): Promise<void>;
  resize(info: TerminalInfo, size: TerminalSize): Promise<void>;
  acknowledge(info: TerminalInfo, sequence: number): Promise<void>;
  close(info: TerminalInfo): Promise<void>;
}
export interface TerminalTab {
  id: string;
  sessionId: string;
  serverId: string;
  title: string;
  kind: 'ssh' | 'local';
  localShell?: 'cmd' | 'powerShell' | 'default';
  hostedSession?: RemoteSessionHost;
}

export interface TerminalCommandBlock {
  id: string;
  command: string;
  output: string;
  startedAt: number;
  endedAt: number | null;
  exitCode: number | null;
  serverId: string;
  terminalTabId: string;
  duration: number | null;
  collapsed: boolean;
  truncated: boolean;
  interruption: string | null;
  status: 'running' | 'success' | 'failed';
}

export type ShellIntegrationStatus = 'inactive' | 'starting' | 'ready' | 'unsupported' | 'closed';
export interface CommandBlockSnapshot {
  blocks: readonly TerminalCommandBlock[];
  integration: ShellIntegrationStatus;
  message: string | null;
  shell: string | null;
  runningId: string | null;
}
