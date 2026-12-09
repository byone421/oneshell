import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { readTheme, themes, type Theme } from './themes';

export function useTheme(): [Theme, Dispatch<SetStateAction<Theme>>] {
  const [theme, setTheme] = useState(readTheme);

  useEffect(() => {
    const syncTheme = (event: StorageEvent) => {
      if (event.key === 'oneshell-theme') setTheme(themes.find((item) => item === event.newValue) ?? 'light');
    };
    window.addEventListener('storage', syncTheme);
    return () => window.removeEventListener('storage', syncTheme);
  }, []);

  return [theme, setTheme];
}
