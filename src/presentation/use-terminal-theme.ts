import { useEffect, useState } from 'react';
import { readTerminalTheme, terminalThemeOptions, type TerminalThemeId } from './themes';

export function useTerminalTheme(): [TerminalThemeId, (theme: TerminalThemeId) => void] {
  const [theme, setTheme] = useState(readTerminalTheme);

  useEffect(() => {
    localStorage.setItem('oneshell-terminal-theme', theme);
  }, [theme]);

  useEffect(() => {
    const syncTheme = (event: StorageEvent) => {
      if (event.key === 'oneshell-terminal-theme') {
        setTheme(terminalThemeOptions.find((item) => item === event.newValue) ?? 'follow-app');
      }
    };
    window.addEventListener('storage', syncTheme);
    return () => window.removeEventListener('storage', syncTheme);
  }, []);

  return [theme, setTheme];
}
