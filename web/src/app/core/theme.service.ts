import { DOCUMENT, Injectable, effect, inject, signal } from '@angular/core';

export type ThemePref = 'system' | 'light' | 'dark';
export type Wallpaper = 'plain' | 'paint' | 'aurora';
const STORAGE_KEY = 'gg-theme';
const WALLPAPER_KEY = 'gg-wallpaper';
const APP_WALLPAPER_KEY = 'gg-app-wallpaper';

/** Light/dark theme via CSS `color-scheme`; Material M3 tokens use light-dark(). */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  readonly pref = signal<ThemePref>(readStored());
  /** Chat background, saved on this device. */
  readonly wallpaper = signal<Wallpaper>(readWallpaper(WALLPAPER_KEY));
  /** Background behind every page, saved on this device. */
  readonly appWallpaper = signal<Wallpaper>(readWallpaper(APP_WALLPAPER_KEY));

  constructor() {
    effect(() => {
      const pref = this.pref();
      this.document.documentElement.style.colorScheme = pref === 'system' ? 'light dark' : pref;
      localStorage.setItem(STORAGE_KEY, pref);
    });
    effect(() => localStorage.setItem(WALLPAPER_KEY, this.wallpaper()));
    effect(() => {
      const wall = this.appWallpaper();
      this.document.documentElement.dataset['appWall'] = wall;
      localStorage.setItem(APP_WALLPAPER_KEY, wall);
    });
  }

  setAppWallpaper(value: string | null | undefined): void {
    if (value === 'plain' || value === 'paint' || value === 'aurora') this.appWallpaper.set(value);
  }

  setWallpaper(value: string | null | undefined): void {
    if (value === 'plain' || value === 'paint' || value === 'aurora') this.wallpaper.set(value);
  }

  set(pref: string | null | undefined): void {
    if (pref === 'light' || pref === 'dark' || pref === 'system') this.pref.set(pref);
  }
}

function readWallpaper(key: string): Wallpaper {
  const v = localStorage.getItem(key);
  return v === 'paint' || v === 'aurora' ? v : 'plain';
}

function readStored(): ThemePref {
  const v = localStorage.getItem(STORAGE_KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}
