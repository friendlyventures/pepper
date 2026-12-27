// Layout handles invitations outside navigation. Keep the current route and
// any draft in place when a link arrives while the app is running.
export function redirectSystemPath({ initial }: { initial: boolean }) {
  return initial ? '/' : null;
}
