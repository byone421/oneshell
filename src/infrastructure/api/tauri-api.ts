import { invoke } from '@tauri-apps/api/core';

export interface AppHealth {
  success: boolean;
  appName: string;
  version: string;
}

export async function appHealth(): Promise<AppHealth> {
  if (!('__TAURI_INTERNALS__' in window)) {
    return { success: true, appName: 'OneShell', version: '0.1.0 (web preview)' };
  }
  return invoke<AppHealth>('app_health');
}
