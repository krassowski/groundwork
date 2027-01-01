/** Browsers have these methods, but jsdom 20 does not. */
window.matchMedia ??= () => ({ matches: false }) as MediaQueryList;
Element.prototype.animate ??= () =>
  ({
    cancel: () => undefined,
    finished: Promise.resolve()
  }) as unknown as Animation;
Element.prototype.scrollIntoView ??= () => undefined;
performance.getEntriesByType ??= () => [];
window.ResizeObserver ??= class {
  observe = (): void => undefined;
  unobserve = (): void => undefined;
  disconnect = (): void => undefined;
};

export {};
