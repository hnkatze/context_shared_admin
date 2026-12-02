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
`panelOrgId()` disappears. A root session has no organization, so it cannot render an org page; an
org session cannot reach `/organizations`.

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
| T1 | S1-S4, S6, S10 | inline (auth.ts, login.astro, middleware) | — |
| T2 | S5, S9 | inline (db.ts, every page that reads the org) | — |
| T3 | S7 | inline (`/organizations`: list, create, rotate) | — |
| T4 | S2, S8 | inline (env docs, dev_seed, hash script) | — |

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
