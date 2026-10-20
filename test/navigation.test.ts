import { trackNavigation } from '../src/navigation';

/** A React Navigation container ref, faked: routes change, 'state' fires. */
function fakeRef(initial = 'Home') {
  let route: { name: string; params?: object } | undefined = { name: initial };
  const listeners = new Set<() => void>();
  return {
    ref: {
      addListener: (_e: 'state', cb: () => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      getCurrentRoute: () => route,
      isReady: () => true,
    },
    go(name: string, params?: object) {
      route = { name, params };
      for (const l of listeners) l();
    },
    listeners,
  };
}

describe('trackNavigation', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('reports the first screen and each change, debounced and deduplicated', async () => {
    const nav = fakeRef();
    const seen: string[] = [];
    const sub = trackNavigation(nav.ref, async (name) => void seen.push(name));
    jest.advanceTimersByTime(400);
    nav.go('Product');
    jest.advanceTimersByTime(100);
    nav.go('Cart');
    jest.advanceTimersByTime(100);
    nav.go('Checkout');
    jest.advanceTimersByTime(400);
    nav.go('Checkout', { step: 2 }); // same screen again
    jest.advanceTimersByTime(400);
    expect(seen).toEqual(['Home', 'Checkout']);
    sub.remove();
    expect(nav.listeners.size).toBe(0);
    nav.go('Home');
    jest.advanceTimersByTime(400);
    expect(seen).toEqual(['Home', 'Checkout']);
  });

  it('sends route params only when allowed, primitives only', () => {
    const nav = fakeRef();
    const seen: [string, Record<string, unknown> | undefined][] = [];
    trackNavigation(nav.ref, async (name, params) => void seen.push([name, params]), { captureParams: ['id'] });
    jest.advanceTimersByTime(400);
    nav.go('Product', { id: 42, email: 'a@b.c', tags: ['x'] });
    jest.advanceTimersByTime(400);
    expect(seen).toEqual([
      ['Home', undefined],
      ['Product', { id: 42 }],
    ]);
  });

  it('names routes with nameOf, skipping the ones it returns null for', () => {
    const nav = fakeRef('Splash');
    const seen: string[] = [];
    trackNavigation(nav.ref, async (name) => void seen.push(name), { nameOf: (r) => (r.name === 'Splash' ? null : r.name.toLowerCase()) });
    jest.advanceTimersByTime(400);
    nav.go('Feed');
    jest.advanceTimersByTime(400);
    expect(seen).toEqual(['feed']);
  });

  it('does nothing with something that is not a navigation container', () => {
    const sub = trackNavigation({} as never, async () => undefined);
    expect(() => sub.remove()).not.toThrow();
    expect(() => trackNavigation(null, async () => undefined).remove()).not.toThrow();
  });
});
