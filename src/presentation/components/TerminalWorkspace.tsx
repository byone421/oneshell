import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { Server } from '@/domain/entities/server';
import type { TerminalTab } from '@/domain/entities/terminal';
import type { Theme, TerminalThemeId } from '@/presentation/themes';
import { ConnectionPanel } from './ConnectionPanel';
import { TerminalView } from './TerminalView';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { useTerminalStore } from '@/presentation/stores/terminal-store';
import { activeSessionHost } from '@/presentation/stores/session-hosting-preferences';

export type TerminalArrangement = 'single' | 'vertical' | 'horizontal' | 'grid';

export function TerminalWorkspace({ theme, terminalTheme, servers, selected, visible, arrangement, showTabNumbers, onConfigure, rightPanel, onTogglePanel }: {
  theme: Theme;
  terminalTheme: TerminalThemeId;
  servers: Server[]; selected: Server | null; visible: boolean; onConfigure: () => void;
  arrangement: TerminalArrangement;
  showTabNumbers: boolean;
  rightPanel: 'sftp' | 'monitor' | 'services' | 'forwarding' | null; onTogglePanel: (panel: 'sftp' | 'monitor' | 'services' | 'forwarding', tab: TerminalTab) => void;
}) {
  const { sessions } = useSshStore();
  const { tabs, activeId, open, select } = useTerminalStore();
  const opened = useRef(new Set<string>());
  const [trackSizes, setTrackSizes] = useState<{ columns: number[]; rows: number[] }>({ columns: [], rows: [] });
  const drag = useRef<{ axis: 'columns' | 'rows'; index: number; pointerId: number; position: number } | null>(null);
  useEffect(() => {
    for (const session of Object.values(sessions)) {
      if (session.status !== 'connected' || opened.current.has(session.sessionId)) continue;
      opened.current.add(session.sessionId);
      const server = servers.find((server) => server.id === session.serverId);
      if (!tabs.some((tab) => tab.sessionId === session.sessionId)) {
        const reused = useTerminalStore.getState().replaceDisconnectedSession(session.sessionId, session.serverId, server?.name ?? 'SSH');
        if (!reused) open(session.sessionId, session.serverId, server?.name ?? 'SSH', 'ssh', undefined, activeSessionHost(session.serverId));
      }
    }
  }, [sessions, servers, open, tabs]);
  const arranged = arrangement !== 'single' && tabs.length > 1 && activeId !== null;
  const columns = arrangement === 'vertical' ? 1 : arrangement === 'horizontal' ? tabs.length : arrangement === 'grid' && tabs.length === 2 ? 2 : Math.ceil(tabs.length / 2);
  const rows = arrangement === 'horizontal' ? 1 : arrangement === 'vertical' ? tabs.length : arrangement === 'grid' ? Math.ceil(tabs.length / columns) : Math.ceil(tabs.length / 2);
  const fillLastColumn = arranged && arrangement === 'grid' && tabs.length % 2 === 1;
  const columnSizes = trackSizes.columns.length === columns ? trackSizes.columns : Array(columns).fill(1 / columns);
  const rowSizes = trackSizes.rows.length === rows ? trackSizes.rows : Array(rows).fill(1 / rows);
  const adjust = (axis: 'columns' | 'rows', index: number, delta: number) => {
    const count = axis === 'columns' ? columns : rows;
    const size = axis === 'columns' ? workspace.current?.clientWidth : workspace.current?.clientHeight;
    if (!size) return;
    setTrackSizes((current) => {
      const tracks = current[axis].length === count ? [...current[axis]] : Array(count).fill(1 / count);
      const pair = tracks[index] + tracks[index + 1];
      const minimum = Math.min(0.12, pair / 2);
      tracks[index] = Math.max(minimum, Math.min(pair - minimum, tracks[index] + delta / size));
      tracks[index + 1] = pair - tracks[index];
      return { ...current, [axis]: tracks };
    });
  };
  const resizer = (axis: 'columns' | 'rows', index: number, sizes: number[]) => {
    const position = sizes.slice(0, index + 1).reduce((sum, value) => sum + value, 0) * 100;
    const pair = sizes[index] + sizes[index + 1];
    const minimum = Math.min(0.12, pair / 2);
    const vertical = axis === 'columns';
    const style: CSSProperties = vertical
      ? { left: `calc(${position}% - 4px)`, top: 0, bottom: 0, width: 8 }
      : { top: `calc(${position}% - 4px)`, left: 0, right: 0, height: 8 };
    return <div key={`${axis}-${index}`} className={`terminal-resizer ${vertical ? 'vertical' : 'horizontal'}`} role="separator" tabIndex={0}
      aria-label={vertical ? '调整终端列宽' : '调整终端行高'} aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-valuemin={Math.round(minimum / pair * 100)} aria-valuemax={Math.round((pair - minimum) / pair * 100)} aria-valuenow={Math.round(sizes[index] / pair * 100)} style={style}
      onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { axis, index, pointerId: event.pointerId, position: vertical ? event.clientX : event.clientY };
      }}
      onPointerMove={(event: PointerEvent<HTMLDivElement>) => {
        const activeDrag = drag.current;
        if (!activeDrag || activeDrag.pointerId !== event.pointerId) return;
        const position = vertical ? event.clientX : event.clientY;
        adjust(axis, index, position - activeDrag.position);
        activeDrag.position = position;
      }}
      onPointerUp={(event: PointerEvent<HTMLDivElement>) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        drag.current = null;
      }}
      onPointerCancel={() => { drag.current = null; }}
      onKeyDown={(event) => {
        const key = vertical ? (event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0) : (event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0);
        if (key) { event.preventDefault(); adjust(axis, index, key * (workspace.current?.[vertical ? 'clientWidth' : 'clientHeight'] ?? 0) * 0.02); }
      }} />;
  };
  const workspace = useRef<HTMLDivElement>(null);
  return <div className={`terminal-workspace${arranged ? ' arranged' : ''}${fillLastColumn ? ' fill-last-column' : ''}`} hidden={!visible}
    ref={workspace} style={arranged ? {
      gridTemplateColumns: columnSizes.map((size) => `minmax(0, ${size}fr)`).join(' '),
      gridTemplateRows: rowSizes.map((size) => `minmax(0, ${size}fr)`).join(' ')
    } : undefined}>
    <div className="connection-stage" hidden={activeId !== null}><ConnectionPanel selected={selected} onConfigure={onConfigure} /></div>
    {tabs.map((tab, index) => <TerminalView key={tab.id} tab={tab} theme={theme} terminalTheme={terminalTheme} number={showTabNumbers ? index + 1 : undefined} active={visible && tab.id === activeId}
      fillRow={fillLastColumn && index === tabs.length - 1}
      visible={visible && (arranged || tab.id === activeId)} onActivate={arranged ? () => select(tab.id) : undefined}
      rightPanel={tab.id === activeId ? rightPanel : null} onTogglePanel={(panel) => onTogglePanel(panel, tab)} />)}
    {arranged && columnSizes.slice(0, -1).map((_, index) => resizer('columns', index, columnSizes))}
    {arranged && rowSizes.slice(0, -1).map((_, index) => resizer('rows', index, rowSizes))}
  </div>;
}
