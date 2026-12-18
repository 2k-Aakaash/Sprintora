import { useSyncExternalStore } from 'react';
import { getSessionManager, type AppState } from '../session/SessionManager';

/**
 * Subscribes a component to one slice of app state. Slices keep their identity until they
 * change, so a component re-renders only when its slice changes. The chat panel, for
 * example, does not re-render on transfer progress ticks.
 */
export function useAppState<T>(selector: (state: AppState) => T): T {
  const manager = getSessionManager();
  return useSyncExternalStore(manager.store.subscribe, () => selector(manager.store.getState()));
}

export function useManager() {
  return getSessionManager();
}
