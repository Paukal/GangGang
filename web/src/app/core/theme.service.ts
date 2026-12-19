import { DOCUMENT, Injectable, effect, inject, signal } from '@angular/core';

export type ThemePref = 'system' | 'light' | 'dark';
export type Wallpaper = 'plain' | 'paint' | 'aurora';
const STORAGE_KEY = 'gg-theme';
const WALLPAPER_KEY = 'gg-wallpaper';

/** Light/dark theme via CSS `color-scheme`; Material M3 tokens use light-dark(). */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  readonly pref = signal<ThemePref>(readStored());
  /** Chat background, saved on this device. */
  readonly wallpaper = signal<Wallpaper>(readWallpaper());

  constructor() {
    effect(() => {
      const pref = this.pref();
      this.document.documentElement.style.colorScheme = pref === 'system' ? 'light dark' : pref;
      localStorage.setItem(STORAGE_KEY, pref);
    });
    effect(() => localStorage.setItem(WALLPAPER_KEY, this.wallpaper()));
  }

  setWallpaper(value: string | null | undefined): void {
    if (value === 'plain' || value === 'paint' || value === 'aurora') this.wallpaper.set(value);
  }

  set(pref: string | null | undefined): void {
    if (pref === 'light' || pref === 'dark' || pref === 'system') this.pref.set(pref);
  }
}

function readWallpaper(): Wallpaper {
  const v = localStorage.getItem(WALLPAPER_KEY);
  return v === 'paint' || v === 'aurora' ? v : 'plain';
}

function readStored(): ThemePref {
  const v = localStorage.getItem(STORAGE_KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}
