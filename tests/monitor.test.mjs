import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';

const { outputFiles } = await build({ entryPoints: ['src/application/use-cases/monitor.ts'], bundle: true, write: false, format: 'esm', platform: 'node', alias: { '@': resolve('src') } });
const { createMonitorUseCases, appendMetrics } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const flush = () => new Promise(setImmediate);

test('monitor lifecycle serializes delayed start/stop and drops disposed or foreign packets', async () => {
  const calls = [], received = [], failures = [];
  let finishStart, send, firstId;
  const gateway = {
    start: async (sessionId, id, receive) => {
      calls.push(['start', sessionId, id]); firstId ??= id; send = receive;
      await new Promise((resolve) => { finishStart = resolve; });
      return () => calls.push(['detach', id]);
    },
    stop: async (id) => { calls.push(['stop', id]); }
  };
  const monitor = createMonitorUseCases(gateway);
  const stopFirst = monitor.watch('a', (p) => received.push(p), (e) => failures.push(e));
  await flush();
  send({ monitorId: firstId, sessionId: 'wrong' });
  send({ monitorId: 'wrong', sessionId: 'a' });
  send({ monitorId: firstId, sessionId: 'a', metrics: { sessionId: 'wrong' } });
  assert.equal(received.length, 0);
  send({ monitorId: firstId, sessionId: 'a', metrics: null });
  assert.equal(received.length, 1);
  stopFirst(); stopFirst();
  const stopSecond = monitor.watch('a', () => {}, (e) => failures.push(e));
  send({ monitorId: firstId, sessionId: 'a' });
  assert.equal(received.length, 1);
  finishStart(); await flush();
  assert.deepEqual(calls.map((c) => c[0]), ['start', 'detach', 'stop', 'start']);
  finishStart(); await flush(); stopSecond(); await flush();
  assert.deepEqual(calls.map((c) => c[0]), ['start', 'detach', 'stop', 'start', 'detach', 'stop']);
  assert.deepEqual(failures, []);
});
test('immediate unmount never starts sampling and a failed start can retry', async () => {
  let starts = 0, stops = 0; const failures = [];
  const monitor = createMonitorUseCases({ start: async () => { starts++; throw new Error('unsupported'); }, stop: async () => { stops++; } });
  const stop = monitor.watch('a', () => {}, (e) => failures.push(e));
  stop(); await flush(); assert.equal(starts, 0);
  const failed = monitor.watch('a', () => {}, (e) => failures.push(e));
  await flush(); failed(); await flush();
  assert.equal(starts, 1); assert.equal(stops, 0); assert.equal(failures.length, 1);
  monitor.watch('a', () => {}, (e) => failures.push(e)); await flush();
  assert.equal(starts, 2);
});
test('history is bounded by five minutes and count, resets per session or reboot, ignores stale samples', () => {
  let history = [];
  for (let i = 0; i < 200; i++) history = appendMetrics(history, { sessionId: 'a', collectedAt: i * 4000, uptime: i + 1 });
  assert.equal(history.length, 76);
  assert.equal(history[0].collectedAt, 124 * 4000);
  assert.equal(appendMetrics(history, history.at(-2)), history);
  assert.equal(appendMetrics(history, { sessionId: 'b', collectedAt: 1, uptime: 1 }).length, 1);
  assert.equal(appendMetrics(history, { sessionId: 'a', collectedAt: 800000, uptime: 1 }).length, 1);
});
