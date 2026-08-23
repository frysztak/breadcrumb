import { useSyncExternalStore } from "react";

const RELATIVE_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 31_536_000],
  ["month", 2_592_000],
  ["week", 604_800],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
  ["second", 1],
];

const CLOCK_INTERVAL_MS = 60_000;
let clockNow = Date.now();
let clockTimer: ReturnType<typeof setInterval> | null = null;
const clockListeners = new Set<() => void>();

function subscribeToClock(listener: () => void): () => void {
  clockListeners.add(listener);
  if (clockListeners.size === 1) {
    clockTimer = setInterval(() => {
      clockNow = Date.now();
      clockListeners.forEach((currentListener) => currentListener());
    }, CLOCK_INTERVAL_MS);
  }
  return () => {
    clockListeners.delete(listener);
    if (clockListeners.size === 0 && clockTimer !== null) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}

function getClockSnapshot(): number {
  return clockNow;
}

export function useClock(): number {
  return useSyncExternalStore(
    subscribeToClock,
    getClockSnapshot,
    getClockSnapshot,
  );
}

export function formatRelativeTime(
  value: Date | string,
  locale: string,
  now = Date.now(),
): string {
  const seconds = Math.round((new Date(value).getTime() - now) / 1_000);
  const [unit, divisor] =
    RELATIVE_UNITS.find(([, size]) => Math.abs(seconds) >= size) ??
    RELATIVE_UNITS[RELATIVE_UNITS.length - 1]!;
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
    Math.round(seconds / divisor),
    unit,
  );
}

export function useRelativeTime(value: Date | string, locale: string): string {
  return formatRelativeTime(value, locale, useClock());
}

export function useRelativeDate(value: Date | string, locale: string): string {
  const days = Math.max(
    0,
    Math.floor((useClock() - new Date(value).getTime()) / 86_400_000),
  );
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
    -days,
    "day",
  );
}
