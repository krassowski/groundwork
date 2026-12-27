/**
 * Yjs warns when code reads the map of a new cell before the cell joins the
 * notebook.
 */
const warn = console.warn;
console.warn = (...args: unknown[]) => {
  if (!String(args[0]).startsWith('Invalid access: Add Yjs type')) {
    warn(...args);
  }
};

export {};
