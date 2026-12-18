import { useSyncExternalStore } from 'react';

export type ThemePreference = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

const STORAGE_KEY = 'sprintora:theme';
const listeners = new Set<() => void>();
const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: light)') : null;

function readPreference(): ThemePreference {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === 'dark' || value === 'light' || value === 'system') return value;
  } catch {
    // Storage can be blocked (privacy settings); fall back to the default.
  }
  return 'dark';
}

let preference: ThemePreference = readPreference();

function resolve(pref: ThemePreference): ResolvedTheme {
  if (pref === 'system') return media?.matches ? 'light' : 'dark';
  return pref;
}

let snapshot = { preference, resolved: resolve(preference) };

function apply() {
  snapshot = { preference, resolved: resolve(preference) };
  const root = document.documentElement;
  root.classList.toggle('light', snapshot.resolved === 'light');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', snapshot.resolved === 'light' ? '#fdf3e6' : '#150b06');
  listeners.forEach((l) => l());
}

/** Applies the stored theme. Called once before the first render to avoid a flash. */
export function initTheme() {
  apply();
  media?.addEventListener('change', () => {
    if (preference === 'system') apply();
  });
}

export function setTheme(next: ThemePreference) {
  preference = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Not persisted; the choice still applies to this tab.
  }
  apply();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTheme() {
  return useSyncExternalStore(subscribe, () => snapshot);
}
