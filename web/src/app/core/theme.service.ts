import { DOCUMENT, Injectable, effect, inject, signal } from '@angular/core';

export type ThemePref = 'system' | 'light' | 'dark';
const STORAGE_KEY = 'gg-theme';

/** Light/dark theme via CSS `color-scheme`; Material M3 tokens use light-dark(). */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  readonly pref = signal<ThemePref>(readStored());

  constructor() {
    effect(() => {
      const pref = this.pref();
      this.document.documentElement.style.colorScheme = pref === 'system' ? 'light dark' : pref;
      localStorage.setItem(STORAGE_KEY, pref);
    });
  }

  set(pref: string | null | undefined): void {
    if (pref === 'light' || pref === 'dark' || pref === 'system') this.pref.set(pref);
  }
}

function readStored(): ThemePref {
  const v = localStorage.getItem(STORAGE_KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}
