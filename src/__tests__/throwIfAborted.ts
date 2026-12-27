/** Browsers have this method, but jsdom 20 does not. */
AbortSignal.prototype.throwIfAborted ??= function (this: AbortSignal): void {
  if (this.aborted) {
    throw this.reason;
  }
};

export {};
