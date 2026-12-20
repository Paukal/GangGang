import { DOCUMENT, Injectable, effect, inject, signal } from '@angular/core';

export type ThemePref = 'system' | 'light' | 'dark';
export type Wallpaper = 'plain' | 'paint' | 'aurora';
export type TextSize = 'normal' | 'large' | 'larger';
const STORAGE_KEY = 'gg-theme';
const WALLPAPER_KEY = 'gg-wallpaper';
const APP_WALLPAPER_KEY = 'gg-app-wallpaper';
const TEXT_SIZE_KEY = 'gg-text-size';
const TEXT_SCALE: Record<TextSize, string> = { normal: '', large: '112.5%', larger: '125%' };

/** Light/dark theme via CSS `color-scheme`; Material M3 tokens use light-dark(). */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  readonly pref = signal<ThemePref>(readStored());
  /** Chat background, saved on this device. */
  readonly wallpaper = signal<Wallpaper>(readWallpaper(WALLPAPER_KEY));
  /** Background behind every page, saved on this device. */
  readonly appWallpaper = signal<Wallpaper>(readWallpaper(APP_WALLPAPER_KEY));
  /** Bigger text for everyone who zooms in, saved on this device. */
  readonly textSize = signal<TextSize>(readTextSize());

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
    // Text sizes are in rem, so the root size scales all text (icons and pictures stay put).
    effect(() => {
      const size = this.textSize();
      this.document.documentElement.style.fontSize = TEXT_SCALE[size];
      localStorage.setItem(TEXT_SIZE_KEY, size);
    });
  }

  setTextSize(value: string | null | undefined): void {
    if (value === 'normal' || value === 'large' || value === 'larger') this.textSize.set(value);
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

function readTextSize(): TextSize {
  const v = localStorage.getItem(TEXT_SIZE_KEY);
  return v === 'large' || v === 'larger' ? v : 'normal';
}

function readStored(): ThemePref {
  const v = localStorage.getItem(STORAGE_KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}
