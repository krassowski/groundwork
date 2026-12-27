/** Browsers have these methods, but jsdom 20 does not. */
window.matchMedia ??= () => ({ matches: false }) as MediaQueryList;
Element.prototype.animate ??= () =>
  ({ finished: Promise.resolve() }) as unknown as Animation;
Element.prototype.scrollIntoView ??= () => undefined;

export {};
