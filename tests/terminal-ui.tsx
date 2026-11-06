// Development-only browser fixture. It never connects SSH or accesses saved credentials.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TerminalView } from '../src/presentation/components/TerminalView';
import { terminalGateway } from '../src/infrastructure/api/terminal-api';
import { useTerminalStore } from '../src/presentation/stores/terminal-store';
import type { TerminalInfo, TerminalPacket } from '../src/domain/entities/terminal';
import '../src/presentation/styles/index.css';

type Stream = { info: TerminalInfo; output: (packet: TerminalPacket) => void; sequence: number; remaining: number; started: number };
const streams = new Map<string, Stream>();
const encoder = new TextEncoder();
const writes: { sessionId: string; channelId: string; text: string }[] = [];
let report = (_text: string) => {};
let frames = 0;
let largestFrameGap = 0;
let lastFrame = 0;
function emit(stream: Stream, data: Uint8Array) {
  stream.output({ ...stream.info, sequence: ++stream.sequence, data: Array.from(data), closed: false, exitCode: null, error: null });
}
function next(stream: Stream) {
  if (!stream.remaining) return;
  stream.remaining--;
  const bytes = new Uint8Array(16384).fill(120);
  bytes.set([13, 10], bytes.length - 2);
  emit(stream, bytes);
}
Object.assign(terminalGateway, {
  async open(info: TerminalInfo, _size: unknown, output: Stream['output']) {
    const stream = { info, output, sequence: 0, remaining: 0, started: 0 };
    streams.set(info.channelId, stream);
    emit(stream, encoder.encode(`\x1b[32m中文终端✅ ANSI 绿色\x1b[0m\r\n${info.sessionId} 独立输出\r\n可在此输入普通测试文字：\r\n`));
    return info;
  },
  async write(info: TerminalInfo, bytes: Uint8Array) {
    writes.push({ ...info, text: new TextDecoder().decode(bytes) });
    const stream = streams.get(info.channelId);
    if (stream) emit(stream, bytes);
  },
  async resize(_info: TerminalInfo, size: { cols: number; rows: number }) { report(`PTY resize 请求 ${size.cols} × ${size.rows}`); },
  async acknowledge(info: TerminalInfo) {
    const stream = streams.get(info.channelId);
    if (!stream?.started) return;
    if (stream.remaining) next(stream);
    else {
      report(`1 MiB 渲染完成：${Math.round(performance.now() - stream.started)} ms；动画帧 ${frames}；最长帧间隔 ${Math.round(largestFrameGap)} ms`);
      stream.started = 0;
    }
  },
  async close(info: TerminalInfo) { streams.delete(info.channelId); }
} satisfies Partial<typeof terminalGateway>);

useTerminalStore.getState().open('fixture-a', 'server-a', '测试 A');
useTerminalStore.getState().open('fixture-b', 'server-b', '测试 B');
declare global {
  interface Window {
    terminalFixture: {
      writes: typeof writes;
      openShared: () => void;
      closeShell: () => void;
    };
  }
}
window.terminalFixture = {
  writes,
  openShared: () => useTerminalStore.getState().open('fixture-a', 'server-a', '测试 A 共用'),
  closeShell: () => {
    const tab = useTerminalStore.getState().tabs.find((tab) => tab.id === useTerminalStore.getState().activeId);
    for (const stream of streams.values()) {
      if (stream.info.sessionId === tab?.sessionId) stream.output({ ...stream.info, sequence: ++stream.sequence, data: [], closed: true, exitCode: 0, error: null });
    }
  }
};
function App() {
  const { tabs, activeId, select } = useTerminalStore();
  const [result, setResult] = useState('等待测试');
  report = setResult;
  const bulk = () => {
    const stream = [...streams.values()].find((s) => s.info.sessionId === tabs.find((t) => t.id === activeId)?.sessionId);
    if (!stream) return;
    frames = 0; largestFrameGap = 0; lastFrame = performance.now();
    const frame = (time: number) => {
      largestFrameGap = Math.max(largestFrameGap, time - lastFrame); lastFrame = time; frames++;
      if (stream.started) requestAnimationFrame(frame);
    };
    stream.started = performance.now(); stream.remaining = 64;
    requestAnimationFrame(frame); next(stream);
  };
  return <div className="app-shell" style={{ padding: 16, gap: 8 }}>
    <strong>阶段三 UI 测试夹具：模拟 IPC，非真实 SSH</strong>
    <div>{tabs.map((tab) => <button key={tab.id} onClick={() => select(tab.id)}>{tab.title}</button>)} <button onClick={bulk}>渲染 1 MiB 输出</button></div>
    <output>{result}</output>
    <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>{tabs.map((tab) => <TerminalView key={tab.id} tab={tab} active={activeId === tab.id} />)}</div>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
