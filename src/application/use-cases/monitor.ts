import type { MonitorGateway, MonitorPacket, ServerMetrics } from '@/domain/entities/monitor';

export function appendMetrics(history: ServerMetrics[], next: ServerMetrics) {
  const previous = history.at(-1);
  if (previous?.sessionId === next.sessionId && previous.collectedAt >= next.collectedAt) return history;
  const current = previous?.sessionId === next.sessionId && previous.uptime < next.uptime ? history : [];
  return [...current.filter((point) => point.collectedAt >= next.collectedAt - 5 * 60_000), next].slice(-76);
}

export function createMonitorUseCases(gateway: MonitorGateway) {
  // Serialize start/stop for each session, including React StrictMode's setup/cleanup.
  const pending = new Map<string, Promise<void>>();
  function enqueue(sessionId: string, action: () => Promise<void>) {
    const result = (pending.get(sessionId) ?? Promise.resolve()).then(action);
    const settled = result.catch(() => {});
    pending.set(sessionId, settled);
    void settled.then(() => { if (pending.get(sessionId) === settled) pending.delete(sessionId); });
    return result;
  }
  return {
    watch(sessionId: string, receive: (packet: MonitorPacket) => void, fail: (error: unknown) => void) {
      const monitorId = crypto.randomUUID();
      let disposed = false;
      let detach: (() => void) | undefined;
      let started = false;
      const start = enqueue(sessionId, async () => {
        if (disposed) return;
        detach = await gateway.start(sessionId, monitorId, (packet) => {
          if (!disposed && packet.monitorId === monitorId && packet.sessionId === sessionId && (!packet.metrics || packet.metrics.sessionId === sessionId)) receive(packet);
        });
        started = true;
        if (disposed) detach();
      });
      void start.catch((error: unknown) => { if (!disposed) fail(error); });
      return () => {
        if (disposed) return;
        disposed = true;
        detach?.();
        void enqueue(sessionId, async () => { if (started) await gateway.stop(monitorId); }).catch(fail);
      };
    }
  };
}
