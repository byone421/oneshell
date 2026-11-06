export interface CpuMetrics {
  name: string;
  usagePercent: number | null;
  userPercent: number | null;
  systemPercent: number | null;
  idlePercent: number | null;
  userTicks: number;
  systemTicks: number;
  idleTicks: number;
}
export interface ServerMetrics {
  serverId: string;
  sessionId: string;
  collectedAt: number;
  hostname: string;
  operatingSystem: string;
  cpu: CpuMetrics;
  cores: CpuMetrics[];
  memory: { totalBytes: number; usedBytes: number; availableBytes: number; usagePercent: number; swapTotalBytes: number; swapUsedBytes: number };
  disks: { filesystem: string; mountPoint: string; totalBytes: number; usedBytes: number; availableBytes: number; usagePercent: number }[];
  network: { name: string; receivedBytes: number; sentBytes: number; receiveRate: number | null; sendRate: number | null }[];
  uptime: number;
  loadAverage: [number, number, number];
}
export interface MonitorPacket {
  monitorId: string;
  sessionId: string;
  metrics: ServerMetrics | null;
  stopped: boolean;
  error: string | null;
}
export interface MonitorGateway {
  start(sessionId: string, monitorId: string, onPacket: (packet: MonitorPacket) => void): Promise<() => void>;
  stop(monitorId: string): Promise<void>;
}
