import { useSyncExternalStore } from "react";

// The class period picked at the top of the page, kept in this browser. Like the team picker, it
// narrows every roster-style page to one period (null = all periods).
const KEY = "sl.activePeriod";
const listeners = new Set<() => void>();

function get(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
function set(period: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (period) window.localStorage.setItem(KEY, period);
    else window.localStorage.removeItem(KEY);
  } catch {
    /* storage can be blocked; the picker still works until reload */
  }
  listeners.forEach((l) => l());
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useActivePeriod(): [string | null, (period: string | null) => void] {
  const period = useSyncExternalStore(subscribe, get, () => null);
  return [period, set];
}
