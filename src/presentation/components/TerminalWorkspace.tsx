import { useEffect, useRef } from 'react';
import type { Server } from '@/domain/entities/server';
import { ConnectionPanel } from './ConnectionPanel';
import { TerminalView } from './TerminalView';
import { useSshStore } from '@/presentation/stores/ssh-store';
import { useTerminalStore } from '@/presentation/stores/terminal-store';

export function TerminalWorkspace({ servers, selected, visible, onConfigure, rightPanel, onTogglePanel }: {
  servers: Server[]; selected: Server | null; visible: boolean; onConfigure: () => void;
  rightPanel: 'sftp' | 'monitor' | 'services' | null; onTogglePanel: (panel: 'sftp' | 'monitor' | 'services') => void;
}) {
  const { sessions } = useSshStore();
  const { tabs, activeId, open } = useTerminalStore();
  const opened = useRef(new Set<string>());
  useEffect(() => {
    for (const session of Object.values(sessions)) {
      if (session.status !== 'connected' || opened.current.has(session.sessionId)) continue;
      opened.current.add(session.sessionId);
      const server = servers.find((server) => server.id === session.serverId);
      if (!tabs.some((tab) => tab.sessionId === session.sessionId)) open(session.sessionId, session.serverId, server?.name ?? 'SSH');
    }
  }, [sessions, servers, open, tabs]);
  return <div className="terminal-workspace" hidden={!visible}>
    <div className="connection-stage" hidden={activeId !== null}><ConnectionPanel selected={selected} onConfigure={onConfigure} /></div>
    {tabs.map((tab) => <TerminalView key={tab.id} tab={tab} active={visible && tab.id === activeId} rightPanel={rightPanel} onTogglePanel={onTogglePanel} />)}
  </div>;
}
