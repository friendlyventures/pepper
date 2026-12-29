// Electron receives browser network changes even with the window in the tray.
// Mobile and macOS resolve their own platform implementations.
export function subscribeReconnect(reconnect: () => void, _onCost?: (unmetered: boolean) => void) {
  window.addEventListener('online', reconnect);
  window.addEventListener('pepper-resume', reconnect);
  return () => {
    window.removeEventListener('online', reconnect);
    window.removeEventListener('pepper-resume', reconnect);
  };
}
