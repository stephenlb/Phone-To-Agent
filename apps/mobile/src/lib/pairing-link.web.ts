/** A pairing code from the address, as in https://…/#p2a1:… */
let linked = '';

function readAddress(): void {
  if (!location.hash.startsWith('#p2a1:')) return;
  linked = location.hash.slice(1);
  // Keeps the code out of the browser history.
  history.replaceState(history.state, '', location.pathname + location.search);
}

readAddress();
// Another code was scanned while the page was open.
addEventListener('hashchange', () => {
  if (location.hash.startsWith('#p2a1:')) location.reload();
});

export const getLinkedCode = (): string => linked;

export function forgetLinkedCode(): void {
  linked = '';
}
