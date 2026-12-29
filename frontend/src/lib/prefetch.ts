/**
 * Page code is split per page and loaded on first visit. Once someone is signed in, the remaining pages are
 * fetched quietly in the background (one at a time, only while the browser is idle and not on a data-saver
 * connection), so moving between pages later doesn't wait for a download.
 */
const loaders: (() => Promise<unknown>)[] = [];
let started = false;

export function registerPage(load: () => Promise<unknown>) {
  loaders.push(load);
}

export function prefetchPages() {
  if (started) return;
  started = true;
  const conn = (navigator as any).connection;
  if (conn?.saveData || /(^|-)2g$/.test(conn?.effectiveType ?? '')) return;
  const idle: (cb: () => void) => void = (window as any).requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 300));
  const queue = [...loaders];
  const next = () => {
    const load = queue.shift();
    if (!load) return;
    load().catch(() => undefined).finally(() => idle(next));
  };
  // Give the current page a head start before using the network for anything else.
  setTimeout(() => idle(next), 3000);
}
