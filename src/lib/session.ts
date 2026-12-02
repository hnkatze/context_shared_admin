import type { AstroCookies } from "astro";

import { SESSION_COOKIE, readSession, type SessionKind } from "./auth";

export type PanelSession = SessionKind & { readonly exp: number };

/** The session behind this request, already signature-checked and shape-checked. */
export function currentSession(cookies: AstroCookies): PanelSession | null {
  return readSession(cookies.get(SESSION_COOKIE)?.value);
}

/**
 * The organization a page may read. A root session has none — it manages organizations
 * rather than reading a board — so this returns null for it and the middleware has
 * already sent that session somewhere it can work.
 *
 * The org comes from the session and from nowhere else: keeping PANEL_ORG_ID alive beside
 * it would mean two answers to one question, and the wrong one would win by accident.
 */
export function sessionOrgId(cookies: AstroCookies): string | null {
  const session = currentSession(cookies);
  return session !== null && session.kind === "org" ? session.orgId : null;
}
