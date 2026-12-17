'use client';
import { useEffect, useState } from 'react';

type Theme = 'light' | 'dark';
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme | null>(null);
  useEffect(() => { setTheme((document.documentElement.dataset.theme as Theme) ?? 'light'); }, []);
  const toggle = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('theme', next);
    setTheme(next);
  };
  return <button onClick={toggle} aria-label="Toggle colour theme" title="Toggle colour theme">{theme === 'dark' ? 'Light theme' : 'Dark theme'}</button>;
}

/** Runs before paint: stored choice, else the operating system preference. */
export const themeScript = `(function(){try{var t=localStorage.getItem('theme');if(t!=='light'&&t!=='dark'){t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}document.documentElement.dataset.theme=t}catch(e){}})();`;
