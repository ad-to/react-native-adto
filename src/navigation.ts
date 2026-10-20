import { screenParams } from './internal/screenParams';

/** The part of a React Navigation container ref (`createNavigationContainerRef`,
 *  `useNavigationContainerRef`, Expo Router's `useNavigationContainerRef`) the
 *  tracker uses. Typed structurally: the SDK depends on neither library. */
export type NavigationRefLike = {
  addListener(event: 'state', callback: () => void): (() => void) | { remove(): void } | void;
  getCurrentRoute(): { name: string; params?: object } | undefined;
  isReady?(): boolean;
};

export type ScreenTrackingOptions = {
  /** How long a screen must stay current before it is reported (default 350 ms). */
  debounceMs?: number;
  /** Route params whose values may go with the name: strings (cut to 256
   *  characters), finite numbers and booleans. Default none. */
  captureParams?: string[];
  /** The screen name of a route; null skips it. Default `route.name`. */
  nameOf?: (route: { name: string; params?: object }) => string | null;
};

/**
 * Report every screen a React Navigation (or Expo Router) container
 * shows as a screen view. Rapid transitions collapse into the screen that
 * settles; the same screen twice in a row is reported once; only the name is
 * sent unless [options.captureParams] names params. Returns the
 * subscription. A ref that is not a navigation container does nothing.
 */
export function trackNavigation(
  ref: NavigationRefLike | null | undefined,
  track: (name: string, params?: Record<string, unknown>) => Promise<void>,
  options: ScreenTrackingOptions = {},
): { remove(): void } {
  if (!ref || typeof ref.addListener !== 'function' || typeof ref.getCurrentRoute !== 'function') return { remove() {} };
  const debounceMs = options.debounceMs ?? 350;
  const allow = options.captureParams ?? [];
  let last: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const report = () => {
    timer = null;
    if (stopped) return;
    let route: { name: string; params?: object } | undefined;
    try {
      route = ref.getCurrentRoute();
    } catch {
      return;
    }
    if (!route) return;
    const name = (options.nameOf ? options.nameOf(route) : route.name)?.trim();
    if (!name || name === last) return;
    last = name;
    const params = allow.length ? screenParams(route.params as Record<string, unknown> | undefined, allow) : null;
    track(name, params ?? undefined).catch(() => {
      // Before initialize() there is nowhere to send it.
    });
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(report, debounceMs);
  };

  const sub = ref.addListener('state', schedule);
  // The screen already showing when tracking starts.
  if (ref.isReady?.() ?? true) schedule();
  return {
    remove() {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (typeof sub === 'function') sub();
      else sub?.remove?.();
    },
  };
}
