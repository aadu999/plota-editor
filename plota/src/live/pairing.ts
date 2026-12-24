/** The live canvas is not part of the public source. A link meant for it still leaves the address bar: it carries a key. */
export function takeLiveHash(): void {
  if (typeof window === 'undefined' || !window.location.hash.startsWith('#live=')) return;
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
}
