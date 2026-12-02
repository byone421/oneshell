export interface TerminalSize { cols: number; rows: number }
export interface TerminalInfo { sessionId: string; channelId: string; localShell?: 'cmd' | 'powerShell' | 'default' }
export interface TerminalPacket extends TerminalInfo {
  sequence: number;
  data: number[];
  closed: boolean;
  exitCode: number | null;
  error: string | null;
}
export interface TerminalGateway {
  open(info: TerminalInfo, size: TerminalSize, onPacket: (packet: TerminalPacket) => void): Promise<TerminalInfo>;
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
}
