# Environment

Every variable the panel reads, where it comes from, and what breaks without it. Keep this list
complete: a missing variable here is either a panel that will not start or — worse — a login that
fails with "the panel is missing its login configuration" when the real problem is somewhere else.

Nothing in this file is a secret. Values live in `.env` locally and in the deployment's environment
settings in production, and those two are **not** the same file with the same values.

## Required

| Variable | What it is | Without it |
|---|---|---|
| `CONTEXT_SHARED_DATABASE_URL` | Postgres connection string. Local: `postgres://mcp_app:mcp@localhost:55432/context_shared`. Production: the Supabase **pooler on port 6543**, role `context_app`. | The panel throws on the first query and every page says it cannot reach the board. |
| `PANEL_SESSION_SECRET` | Random string used as one half of the cookie's HMAC key. | No session can be signed or verified: every request bounces to `/login`. |
| `PANEL_PASSWORD_HASH` | The **super admin's** password, as a scrypt hash. | No login of any kind: the hash is also half of the cookie key. |

Generate the two secrets:

```bash
# the password hash, which is also half the cookie key
node scripts/hash-password.mjs 'the password you want'

# a session secret, once per environment
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

The hash is `scrypt:N:r:p:salt:key` — **colon-separated on purpose**. A conventional `$`-separated
hash arrives truncated because Vite expands `$1` inside a `.env` file, and a truncated hash accepts
every password.

## Required for the super admin door

| Variable | What it is | Without it |
|---|---|---|
| `PANEL_ROOT_ID` | The id the super admin types into the sign-in form, together with `PANEL_PASSWORD_HASH`. Anything you can type, e.g. `root`. | **No root door.** Organization logins still work; there is simply nobody who can create organizations. |

`/organizations` is the only page that id reaches. It lists the directory, creates an organization
and its shared password together, and rotates a password. An organization session cannot open it,
and a root session cannot open a board.

## Optional

| Variable | What it is | Without it |
|---|---|---|
| `CONTEXT_SHARED_MCP_URL` | The MCP endpoint this board lives at, e.g. `https://<service>.up.railway.app/mcp`. | `/keys` does not offer the "Connect an agent" section: no snippet, no copy button. Nothing breaks — the panel just has nothing to say about connecting. Hard-coding it would make a fork hand out somebody else's deployment. |

## Gone, and what replaced it

| Was | Now |
|---|---|
| `PANEL_ORG_ID` | Removed. The organization comes from the session — from the id typed at login, verified against the organization's own credential. Keeping both would mean two answers to one question, and the wrong one would win by accident. |
| A single shared panel password | One credential per organization (`app.org_credentials`), plus the super admin's from `PANEL_PASSWORD_HASH`. |

## The deployment must have the schema

The panel calls functions that only exist from migration `0006` on:

- `app.panel_org_credentials(org_id)` — verifies an organization's password.
- `app.create_organization(slug, name, password_hash)` — creates the organization and its credential together.
- `app.set_org_password(org_id, password_hash)` — rotates one.
- `app.current_panel_role()` and the root policy, from `0008` — lets the super admin read the directory.

Point the panel at a database that stops at `0003` and **nobody can sign in, root included**, and the
page reports it as missing login configuration. Apply the migrations to that database before pointing
at it:

```bash
supabase link --project-ref <ref>
supabase db push          # applies supabase/migrations/*.sql in filename order
```

There is no CI in this repository: pushing to `main` deploys the panel and does **not** touch the
database. The two are separate steps.

## Development, ready to use

`bash scripts/dev-up.sh` in the `context-shared` repository recreates the local database, applies
every migration and loads `supabase/seed/dev_seed.sql`. That seed carries:

| Who | Id | Password |
|---|---|---|
| Organization `dev` | `33333333-3333-3333-3333-333333333333` | `dev-panel-password` |
| Organization `rival` | `44444444-4444-4444-4444-444444444444` | `dev-panel-password` |
| Super admin | whatever you set in `PANEL_ROOT_ID` | the password behind `PANEL_PASSWORD_HASH` |

The seed is development only. Its password is in this file on purpose, which is exactly why it must
never reach a deployment.
