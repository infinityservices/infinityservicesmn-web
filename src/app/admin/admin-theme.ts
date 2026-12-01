import { Injectable, signal } from '@angular/core';

export type AdminTheme = 'dark' | 'light';

const STORAGE_KEY = 'is-admin-theme';
const HTML_CLASS = 'admin-dark';

/**
 * Light/dark theme for the admin area. Dark is the default; the choice is
 * remembered per browser. The class lives on <html> so the page background
 * matches too; AppComponent removes it on any navigation outside /admin.
 */
@Injectable({ providedIn: 'root' })
export class AdminThemeService {
  readonly theme = signal<AdminTheme>(readStored());

  /** Applies the theme while an admin screen is showing. */
  attach() {
    this.apply();
  }

  toggle() {
    this.theme.set(this.theme() === 'dark' ? 'light' : 'dark');
    try {
      localStorage.setItem(STORAGE_KEY, this.theme());
    } catch {
      /* storage blocked: the choice lasts until reload */
    }
    this.apply();
  }

  private apply() {
    document.documentElement.classList.toggle(HTML_CLASS, this.theme() === 'dark');
  }
}

function readStored(): AdminTheme {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}
