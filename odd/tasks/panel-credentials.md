# panel-credentials — one door, two kinds of key

The panel has one password in an environment variable and no idea who is behind it. That worked
while the board had one tenant and one operator. It has organizations now, each with its own
credential (`app.org_credentials`, migration 0006), and a super admin who creates them.

This feature gives the panel the door that matches: **an id and a password**, where the id is either
the super admin's or an organization's.

Branch: `feat/panel-credentials`, from `feat/card-roles-panel`.

## Specs

**S1.** The login form takes `id` and `password`. Nothing else. An unknown id and a wrong password
produce the same answer, in the same words, with the same status: the form must not tell an
attacker which half of the guess was right.

**S2.** The super admin's credential is configuration, not data: `PANEL_ROOT_ID` and
`PANEL_ROOT_PASSWORD_HASH` in the environment, hashed by the same `scripts/hash-password.mjs` that
already produces the current value. No row, no bootstrap SQL, and no organization can grant itself
the role.

**S3.** Any other id must be an organization id. The panel verifies the password against
`app.panel_org_credentials(org_id)` — the SECURITY DEFINER function migration 0006 added — using
scrypt and a timing-safe compare. An id that is not a uuid is not "looked up and found missing"; it
is refused before any query.

**S4.** The session cookie carries `{ exp, kind: "root" }` or `{ exp, kind: "org", orgId }`, signed
with the existing HMAC. Rotating the root password still invalidates every session, because the
password hash is part of the MAC key.

**S5.** The organization a page reads comes from the **session**, not from `PANEL_ORG_ID`.
`panelOrgId()` disappears. An org session cannot reach `/organizations`.

**S6.** The rate limiter keeps working unchanged and stays per client address: it is the only thing
between the door and a password guess, and "there are now two kinds of id" must not weaken it.

**S7.** The root session can list organizations, create one (slug, name, password) and rotate any
organization's password — the three writes `app.create_organization` and `app.set_org_password`
already make atomic.

**S8.** `supabase/seed/dev_seed.sql` gains a credential for each seeded organization, so a fresh
`bash scripts/dev-up.sh` leaves a board somebody can actually log into. Today it cannot.

**S9.** Every org page keeps working under an org session, with the same behaviour and the same
tests. That is the regression guard for the whole feature.

**S10.** No password in a URL, in a log line, or in an error message; every comparison timing-safe;
`Cache-Control: no-store` on every response that could carry a credential.

## Tasks

| ID | Specs | Route | Commit |
|---|---|---|---|
| T1 | S1-S4, S6, S10 | inline (auth.ts, login.astro, middleware) | `4b52ff6` |
| T2 | S5, S9 | inline (db.ts, session.ts, five pages) | `4b52ff6` |
| T3 | S7 | inline (`/organizations`: list, create, rotate) | `4b52ff6` |
| T4 | S2, S8 | inline (dev_seed credentials; env documented below) | `b9a683e` |

## Log

**L1** user: "Yo tengo super admin, entro y creo las organizaciones cada organizacion tiene un id,
los que pueden ver el board web entran con una constrasena y ese id, que los gestionare desde mi
super admin claro"
**L2** user, on where the super admin's credential lives: "cremos credenciales, un id para super
admin y contrasena, que podemos poner con env"
**L3** decision: the id is the discriminator, so there is one form and one door. A separate
`/root` route would tell an attacker which half of the system to attack, and would need a second
login page that could drift from the first.
**L4** boundary: this is an authentication change, which is high risk by the harness's own list
(item 2). It is not written at the end of a long session: the document lands first, the code starts
with the next unit, and the session shape (S4) is the part to get right before anything else is
built on top of it.

**L5** deviation, recorded because it changed a spec: the root's password hash keeps the name
`PANEL_PASSWORD_HASH` and only `PANEL_ROOT_ID` is new. Renaming the hash to
`PANEL_ROOT_PASSWORD_HASH` would have broken every existing `.env` silently, and the panel's `.env`
is not readable from this session (the harness blocks the path), so a rename could not even be
applied locally. Adding one variable is the smaller move.

**L6** S7 needed a migration this document did not plan for: `organizations` carries FORCE row level
security keyed on the tenant, and a root session has no tenant, so it could not list the directory it
manages. Migration `0008_panel_root.sql` (commit `b9a683e`) splits the policy instead of widening it:
root may READ, writes stay in the definer functions. Recorded there because the flag is a GUC and
that is the exact shape of the boundary.

**L7** verified end to end against a running server, not just by compiling: an organization signs in
with its id and password and reads its board; it is turned away from `/organizations`; root signs in,
sees the directory, creates a third organization, and that third one signs in; a wrong password and
an unknown uuid both answer 401 with the same sentence. Ten checks, all through HTTP.

**L8** `dev_seed.sql` now carries `dev-panel-password` for the two seeded organizations. It has to
be the last block in that file: the credentials reference `organizations`, and the seed creates the
second one further up. Found by running it, not by reading it.

**L9** user, choosing what the super admin may reach: "Sí, acceso completo a cualquier board".

So a root session may open any organization's board and write in it. The acting organization lives
inside the **signed** session payload (`{kind:'root', actingOrgId}`), never in a second cookie: a
capability the browser can set by hand is not a capability. The middleware lets a root into a board
only when that field is present, and `/organizations` stays reachable so it can leave.

Consequence, stated here because it belongs in a policy and not only in a comment: **the root
credential now reads and writes the context of every tenant.** RLS still separates tenants from each
other; what changes is that one credential is deliberately outside that separation. Writes made
while acting are recorded as the organization's own, so `issued_by` on a key cannot tell you the
super admin minted it.

**L10** fixed a bug this feature exposed: the masthead rendered the five board links on every page,
so a root session clicked a link and was bounced back by the middleware — five dead ends that looked
alive. The nav is now built from the session kind. Verified against a running server, both ways.
