/**
 * Whether a pathname is one of the anonymous reader routes: the public
 * repository reader (`/public/...`), share links (`/s/<token>`) or the
 * standalone hiring exercise (`/scenarios`). Only the exact example path
 * is public. Repository scenario paths remain in the signed-in workspace.
 *
 * Matching on the literal prefix means an organization whose username is
 * "public" is unreachable at /public/<repo> — a static segment outranks
 * $organization. That org is still reachable everywhere else in the app.
 * `/s` costs nothing in the same way: a username is at least three
 * characters, so no organization can be named `s`.
 */
export function isPublicRoutePathname(pathname: string): boolean {
  return pathname === '/scenarios' ||
    pathname === '/scenarios/' ||
    pathname === '/public' ||
    pathname.startsWith('/public/') ||
    pathname.startsWith('/s/')
}
