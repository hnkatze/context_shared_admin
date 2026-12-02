import type { AstroCookies } from "astro";

import { SESSION_COOKIE, readSession, type Session, type SessionKind } from "./auth";

export type PanelSession = SessionKind & { readonly exp: number };

/** The session behind this request, already signature-checked and shape-checked. */
export function currentSession(cookies: AstroCookies): PanelSession | null {
  return readSession(cookies.get(SESSION_COOKIE)?.value);
}

/**
 * Writes the cookie. One place, so no page can mint a session with different flags —
 * `httpOnly` is the difference between a session and a token any script can read.
 */
export function storeSession(cookies: AstroCookies, session: Session): void {
  cookies.set(SESSION_COOKIE, session.value, {
    httpOnly: true,
    secure: import.meta.env.PROD,
    sameSite: "lax",
    path: "/",
    maxAge: session.maxAge,
  });
}

/**
 * The organization whose board this request may read.
 *
 * An organization session has exactly one. A root session has none unless it chose one:
 * the super admin opens a board deliberately, and until it does, it has no board at all.
 * The acting organization travels inside the signed session, so it cannot be set by hand.
 */
export function sessionOrgId(cookies: AstroCookies): string | null {
  const session = currentSession(cookies);
  if (session === null) return null;
  if (session.kind === "org") return session.orgId;
  return session.actingOrgId ?? null;
}

/** True while a root session is looking at somebody else's board. */
export function rootIsActing(cookies: AstroCookies): boolean {
  const session = currentSession(cookies);
  return session !== null && session.kind === "root" && session.actingOrgId !== undefined;
}
