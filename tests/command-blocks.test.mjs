import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const { outputFiles } = await build({
  entryPoints: ['src/application/use-cases/command-blocks.ts', 'src/infrastructure/api/shell-integration.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  outdir: 'out',
  alias: { '@': resolve('src') }
});
const useCasesFile = outputFiles.find((file) => file.path.endsWith('command-blocks.js'));
const shellIntegrationFile = outputFiles.find((file) => file.path.endsWith('shell-integration.js'));
const useCases = await import('data:text/javascript;base64,' + Buffer.from(useCasesFile.text).toString('base64'));
const { shellIntegrationCommand } = await import('data:text/javascript;base64,' + Buffer.from(shellIntegrationFile.text).toString('base64'));

const terminalToken = (token, event) => '\u001b]6973;' + token + ';' + event + '\u0007';
const hexCommand = (command) => Buffer.from(command).toString('hex');

test('Bash/Zsh command lifecycle protocol groups ANSI output and reports real exit codes', async () => {
  let clock = 500;
  const session = useCases.createCommandBlockSession('tab-1', 'server-1', 'nonce', () => clock);
  session.startIntegration();
  session.push(new TextEncoder().encode(terminalToken('nonce', 'ready;bash')));
  assert.equal(session.getSnapshot().integration, 'ready');

  const data = new TextEncoder().encode(terminalToken('nonce', 'start;' + hexCommand('printf red')) + '\u001b[31mred\u001b[0m');
  session.push(data.slice(0, 13));
  session.push(data.slice(13, 28));
  session.push(data.slice(28));
  await delay(60);
  const running = session.getSnapshot().blocks[0];
  assert.equal(running.command, 'printf red');
  assert.equal(running.status, 'running');
  assert.match(running.output, /\u001b\[31mred/u);

  clock += 1250;
  session.push(new TextEncoder().encode(terminalToken('nonce', 'end;0')));
  const success = session.getSnapshot().blocks[0];
  assert.equal(success.status, 'success');
  assert.equal(success.exitCode, 0);
  assert.equal(success.duration, 1250);
  assert.equal(success.output, running.output);

  session.push(new TextEncoder().encode(terminalToken('nonce', 'start;' + hexCommand('false'))));
  session.push(new TextEncoder().encode('denied\r\n'));
  session.push(new TextEncoder().encode(terminalToken('nonce', 'end;1')));
  assert.deepEqual(session.getSnapshot().blocks.map((block) => block.status), ['success', 'failed']);
  assert.equal(session.getSnapshot().blocks[1].exitCode, 1);
  session.dispose();
});

test('ordinary output, prompts, split UTF-8 and unrelated OSC cannot create command boundaries', () => {
  const session = useCases.createCommandBlockSession('tab-2', 'server-2', 'nonce');
  session.startIntegration();
  session.push(new TextEncoder().encode(terminalToken('nonce', 'ready;zsh') + 'user@host% echo no'));
  session.push(new TextEncoder().encode('\u001b]6973;other;start;66616c7365\u0007'));
  assert.equal(session.getSnapshot().blocks.length, 0);
  session.push(new TextEncoder().encode(terminalToken('nonce', 'start;' + hexCommand('print("中文")'))));
  const bytes = new TextEncoder().encode('中文✅');
  session.push(bytes.slice(0, 2));
  session.push(bytes.slice(2));
  session.push(new TextEncoder().encode(terminalToken('nonce', 'end;0')));
  const block = session.getSnapshot().blocks[0];
  assert.equal(block.command, 'print("中文")');
  assert.equal(block.output, '中文✅');
  session.dispose();
});

test('Ctrl+C and SSH loss finalize the active command with explicit interruption state', () => {
  const session = useCases.createCommandBlockSession('tab-3', 'server-3', 'nonce');
  session.startIntegration();
  session.push(new TextEncoder().encode(terminalToken('nonce', 'ready;bash')));
  session.push(new TextEncoder().encode(terminalToken('nonce', 'start;' + hexCommand('sleep 30'))));
  session.interrupt();
  session.push(new TextEncoder().encode(terminalToken('nonce', 'end;130')));
  const interrupted = session.getSnapshot().blocks[0];
  assert.equal(interrupted.status, 'failed');
  assert.equal(interrupted.exitCode, 130);
  assert.equal(interrupted.interruption, '命令由 Ctrl+C 中断');
  session.push(new TextEncoder().encode(terminalToken('nonce', 'start;' + hexCommand('sleep 60'))));
  session.close('SSH 连接已断开');
  assert.equal(session.getSnapshot().blocks[1].status, 'failed');
  assert.equal(session.getSnapshot().blocks[1].interruption, 'SSH 连接已断开');
  assert.equal(session.getSnapshot().runningId, null);
  session.dispose();
});

test('collapse state is independent and clipboard text excludes terminal styling controls', () => {
  const session = useCases.createCommandBlockSession('tab-5', 'server-5', 'nonce');
  session.startIntegration();
  session.push(new TextEncoder().encode(terminalToken('nonce', 'ready;bash')));
  session.push(new TextEncoder().encode(terminalToken('nonce', 'start;' + hexCommand('one')) + '\u001b[31mred\u001b[0m'));
  session.push(new TextEncoder().encode(terminalToken('nonce', 'end;0')));
  session.push(new TextEncoder().encode(terminalToken('nonce', 'start;' + hexCommand('two')) + 'green'));
  session.push(new TextEncoder().encode(terminalToken('nonce', 'end;0')));
  const first = session.getSnapshot().blocks[0];
  session.toggleCollapsed(first.id);
  assert.equal(session.getSnapshot().blocks[0].collapsed, true);
  assert.equal(session.getSnapshot().blocks[1].collapsed, false);
  assert.equal(useCases.terminalPlainText(session.getSnapshot().blocks[0].output), 'red');
  session.dispose();
});

test('command output and block history stay bounded', () => {
  const session = useCases.createCommandBlockSession('tab-4', 'server-4', 'nonce');
  session.startIntegration();
  session.push(new TextEncoder().encode(terminalToken('nonce', 'ready;bash')));
  const large = 'x'.repeat(2 * 1024 * 1024 + 10);
  session.push(new TextEncoder().encode(terminalToken('nonce', 'start;' + hexCommand('large-output')) + large));
  session.push(new TextEncoder().encode(terminalToken('nonce', 'end;0')));
  const block = session.getSnapshot().blocks[0];
  assert.equal(block.output.length, 2 * 1024 * 1024);
  assert.equal(block.truncated, true);
  session.dispose();
});

test('shell integration uses a nonce-scoped protocol and does not edit startup files', () => {
  const command = shellIntegrationCommand('safe-token-123');
  assert.match(command, /Bash/iu);
  assert.match(command, /zsh -i/u);
  assert.match(command, /6973;safe-token-123;start/u);
  assert.match(command, /6973;safe-token-123;end/u);
  assert.match(command, /mktemp -d/u);
  assert.match(command, /rmdir/u);
  assert.match(command, /__oneshell_launch \|\| :/u);
  assert.doesNotMatch(command, /\.bashrc\s*>>|\.zshrc\s*>>/u);
  assert.throws(() => shellIntegrationCommand("bad'; rm -rf /"));
});

const bashPath = process.platform === 'win32'
  ? ['D:/Program Files/Git/bin/bash.exe', 'C:/Program Files/Git/bin/bash.exe', 'C:/Program Files/Git/usr/bin/bash.exe'].find(existsSync)
  : ['/bin/bash', '/usr/bin/bash'].find(existsSync);
test('real Bash emits complete command boundaries and exit codes', { skip: !bashPath }, () => {
  const token = 'bash-test';
  const input = ['echo block-test', 'false', 'exit'].join('\n') + '\n';
  const result = spawnSync(bashPath, ['--noprofile', '--norc', '-c', shellIntegrationCommand(token)], {
    input, encoding: 'utf8', timeout: 6000
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0);
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  for (const event of [
    'ready;bash',
    'start;' + hexCommand('echo block-test'),
    'end;0',
    'start;' + hexCommand('false'),
    'end;1',
    'disabled;1'
  ]) {
    assert.ok(output.includes(terminalToken(token, event)), 'missing OSC event ' + event);
  }
});
