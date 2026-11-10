import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({ entryPoints: ['src/application/use-cases/exit.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { inspectExit } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

test('exit inspection includes pending handshakes, excludes closed sessions, and propagates registry failures', async () => {
  const sessions = ['connected', 'connecting', 'verifyingHost', 'authenticating', 'failed', 'disconnected'].map((status, index) => ({ sessionId: String(index), status }));
  assert.deepEqual(await inspectExit({ list: async () => sessions }), sessions.slice(0, 4));
  assert.deepEqual(await inspectExit({ list: async () => sessions.slice(4) }), []);
  await assert.rejects(inspectExit({ list: async () => { throw new Error('registry unavailable'); } }), /registry unavailable/);
});
