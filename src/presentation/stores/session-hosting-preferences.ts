import type { RemoteSessionHost, RemoteSessionHostTool } from '@/domain/entities/terminal';

export interface SessionHostingPreference {
  enabled: boolean;
  tool: RemoteSessionHostTool;
  name: string;
}

const storageKey = 'oneshell-session-hosting';

function defaultPreference(serverId: string): SessionHostingPreference {
  const suffix = serverId.replace(/[^A-Za-z0-9_.-]/g, '').slice(-8) || 'session';
  return { enabled: false, tool: 'tmux', name: `oneshell-${suffix}` };
}

function readAll(): Record<string, SessionHostingPreference> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) return stored as Record<string, SessionHostingPreference>;
  } catch { /* Invalid preferences are replaced with defaults. */ }
  return {};
}

export function getSessionHostingPreference(serverId: string): SessionHostingPreference {
  const value = readAll()[serverId];
  if (!value || typeof value !== 'object') return defaultPreference(serverId);
  const tool = value.tool === 'screen' ? 'screen' : 'tmux';
  const name = typeof value.name === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(value.name)
    ? value.name
    : defaultPreference(serverId).name;
  return { enabled: value.enabled === true, tool, name };
}

export function saveSessionHostingPreference(serverId: string, preference: SessionHostingPreference): void {
  const all = readAll();
  all[serverId] = preference;
  try { localStorage.setItem(storageKey, JSON.stringify(all)); } catch { /* Keep the current session configuration in memory. */ }
}

export function activeSessionHost(serverId: string): RemoteSessionHost | undefined {
  const preference = getSessionHostingPreference(serverId);
  return preference.enabled ? { tool: preference.tool, name: preference.name } : undefined;
}
