import { defineMiddleware } from "astro:middleware";
import { SESSION_COOKIE, readSession } from "./lib/auth";

/**
 * Signing out clears a cookie and nothing else, so it never needs a session to be valid:
 * a session that is broken, expired or belongs to no board must still be able to leave.
 * Putting it behind the guard also meant a root session was redirected away from its own
 * logout before the handler ever ran.
 */
const PUBLIC_PATHS = new Set(["/login", "/logout"]);

/** Astro's own build output and the favicons; none of it reads tenant data. */
function isPublicAsset(pathname: string): boolean {
  return (
    pathname.startsWith("/_astro/") ||
    pathname.startsWith("/_image") ||
    pathname.startsWith("/favicon.")
  );
}

/**
 * The super admin's area. The root session manages organizations; it has no board to
 * read, because it belongs to none.
 */
function isRootArea(pathname: string): boolean {
  return pathname === "/organizations" || pathname.startsWith("/organizations/");
}

/**
 * The panel mints and revokes API keys, so every route is closed by default and opened
 * by exception; a new page is guarded the moment it is created.
 *
 * Two kinds of session, two areas, and the split lives here rather than in six pages:
 * a root session cannot reach a board and an org session cannot reach the page that
 * creates organizations. A page that forgot the check would be a page that leaks.
 */
export const onRequest = defineMiddleware((context, next) => {
  const { pathname, search } = context.url;
  if (PUBLIC_PATHS.has(pathname) || isPublicAsset(pathname)) return next();

  const session = readSession(context.cookies.get(SESSION_COOKIE)?.value);
  if (session === null) {
    return context.redirect(`/login?next=${encodeURIComponent(`${pathname}${search}`)}`);
  }

  if (session.kind === "root") {
    // The root reaches /organizations always. It reaches a board only after choosing one:
    // that choice is a signed part of the session, so "acting as" is a capability the
    // server granted, not a cookie the browser can invent.
    if (isRootArea(pathname)) return next();
    return session.actingOrgId === undefined ? context.redirect("/organizations") : next();
  }
  return isRootArea(pathname) ? context.redirect("/") : next();
});
