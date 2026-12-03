import { createHash, randomBytes } from "node:crypto";
import { withTenant } from "./db";

export const MAX_KEY_NAME_LENGTH = 100;

const TOKEN_PREFIX = "ctx_";
const TOKEN_BYTES = 32;
const PREFIX_LENGTH = 12;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Columns as Postgres returns them; timestamptz arrives as a Date, nullable ones as null. */
export type ApiKeyRow = {
  readonly id: string;
  readonly name: string;
  readonly key_prefix: string;
  readonly last_used_at: Date | null;
  readonly revoked_at: Date | null;
  readonly created_at: Date;
  readonly role: string;
  readonly expires_at: Date | null;
  readonly issued_by: string;
  /** Empty means the whole organization, which is the honest reading of "no projects". */
  readonly project_slugs: readonly string[];
};

/**
 * One select for both readers. The aggregate has to be in the query rather than fetched per
 * row: a key's scope is what decides which board an agent sees, so it is shown next to the
 * key and never guessed.
 */
const KEY_COLUMNS = `k.id, k.name, k.key_prefix, k.last_used_at, k.revoked_at, k.created_at,
          k.role, k.expires_at, k.issued_by,
          coalesce(array_agg(p.slug order by p.slug) filter (where p.slug is not null), '{}')
            as project_slugs`;
const KEY_FROM = `from api_keys k
          left join api_key_projects kp on kp.api_key_id = k.id
          left join projects p on p.id = kp.project_id`;

export type KeyNameCheck =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly error: string };

export type IssuedKey = {
  /** The only time this value exists anywhere. Nothing but the hash reaches the database. */
  readonly token: string;
  readonly name: string;
  readonly keyPrefix: string;
};

export type RevocationTarget =
  | { readonly status: "found"; readonly key: ApiKeyRow; readonly isLastActive: boolean }
  | { readonly status: "not-found" };

export type RevokeOutcome =
  | { readonly status: "revoked"; readonly name: string }
  | { readonly status: "needs-lockout-confirmation"; readonly name: string }
  | { readonly status: "not-found" };

/**
 * Must stay byte-identical to app.resolve_api_key's
 * `encode(sha256(convert_to(raw_token, 'utf8')), 'hex')` — any drift mints keys that
 * authenticate nowhere, and the failure is silent because only the hash is stored.
 */
function hashToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

function generateToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
}

/** FormData yields `string | File`; a File reaching here is a forged request, not our form. */
export function checkKeyName(raw: string | null): KeyNameCheck {
  if (raw === null) return { ok: false, error: "The name must be submitted as text." };
  const name = raw.trim();
  if (name.length === 0) {
    return { ok: false, error: "Name the key after the agent that will hold it." };
  }
  if (name.length > MAX_KEY_NAME_LENGTH) {
    return { ok: false, error: `Keep the name to ${MAX_KEY_NAME_LENGTH} characters or fewer.` };
  }
  return { ok: true, name };
}

/** Active keys first, newest first, so the row an operator is looking for is at the top. */
export async function listApiKeys(orgId: string): Promise<readonly ApiKeyRow[]> {
  return withTenant(orgId, async (client) => {
    const result = await client.query<ApiKeyRow>(
      `select ${KEY_COLUMNS} ${KEY_FROM}
        group by k.id
        order by (k.revoked_at is not null), k.created_at desc`,
    );
    return result.rows;
  });
}

export type IssueKeyInput = {
  readonly name: string;
  readonly role: "read" | "write";
  /** Empty reaches the whole organization. Anything else narrows it to those projects. */
  readonly projectSlugs: readonly string[];
  readonly expiresAt: Date | null;
  readonly issuedBy: "root" | "org";
};

/**
 * Key and scope are written in one transaction: a key that exists without the projects it was
 * meant to be limited to is a key that reaches the whole organization, which is the exact
 * failure this feature exists to prevent.
 */
export async function issueApiKey(orgId: string, input: IssueKeyInput): Promise<IssuedKey> {
  const token = generateToken();
  const keyPrefix = token.slice(0, PREFIX_LENGTH);

  await withTenant(orgId, async (client) => {
    const inserted = await client.query<{ id: string }>(
      `insert into api_keys (org_id, name, key_prefix, key_hash, role, expires_at, issued_by)
       values ($1, $2, $3, $4, $5, $6, $7)
       returning id`,
      [
        orgId,
        input.name,
        keyPrefix,
        hashToken(token),
        input.role,
        input.expiresAt,
        input.issuedBy,
      ],
    );
    const keyId = inserted.rows.at(0)?.id;
    if (keyId === undefined) throw new Error("inserting the key returned no row");

    for (const slug of input.projectSlugs) {
      const project = await client.query<{ id: string }>(
        "select id from projects where slug = $1 and org_id = $2",
        [slug, orgId],
      );
      const projectId = project.rows.at(0)?.id;
      if (projectId === undefined) {
        throw new Error(`There is no project \`${slug}\` on this board, so nothing was issued.`);
      }
      await client.query(
        "insert into api_key_projects (api_key_id, org_id, project_id) values ($1, $2, $3)",
        [keyId, orgId, projectId],
      );
    }
  });

  return { token, name: input.name, keyPrefix };
}

/**
 * How long a key lasts, in the words the form uses. Days rather than a date: the operator is
 * answering "how long should this live", and a datetime field invites a timezone argument
 * nobody wants at issuance time.
 */
const EXPIRY_CHOICES: Readonly<Record<string, number>> = {
  "": 0,
  "7": 7,
  "30": 30,
  "90": 90,
};

export type KeyScopeCheck =
  | { readonly ok: true; readonly role: "read" | "write"; readonly expiresAt: Date | null }
  | { readonly ok: false; readonly error: string };

export function checkKeyScope(roleRaw: string | null, expiresRaw: string | null): KeyScopeCheck {
  const role = roleRaw === null || roleRaw === "" ? "write" : roleRaw;
  if (role !== "read" && role !== "write") {
    return { ok: false, error: "A key is either read or write; there is no third option." };
  }
  const choice = expiresRaw ?? "";
  const days = EXPIRY_CHOICES[choice];
  if (days === undefined) {
    return { ok: false, error: "That expiry is not one of the offered ones." };
  }
  const expiresAt = days === 0 ? null : new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return { ok: true, role, expiresAt };
}

/** Feeds the confirmation step: revoking the last active key locks every agent out. */
export async function findRevocationTarget(
  orgId: string,
  keyId: string,
): Promise<RevocationTarget> {
  if (!UUID_PATTERN.test(keyId)) return { status: "not-found" };

  return withTenant(orgId, async (client) => {
    const keyResult = await client.query<ApiKeyRow>(
      `select ${KEY_COLUMNS} ${KEY_FROM}
        where k.id = $1 and k.revoked_at is null
        group by k.id`,
      [keyId],
    );
    const key = keyResult.rows.at(0);
    if (key === undefined) return { status: "not-found" };

    const countResult = await client.query<{ active: number }>(
      "select count(*)::int as active from api_keys where revoked_at is null",
    );
    return { status: "found", key, isLastActive: (countResult.rows.at(0)?.active ?? 0) <= 1 };
  });
}

/**
 * The count and the update share one transaction, and the caller's acknowledgement is only
 * honoured against a count taken here — a hidden field cannot talk the panel out of the warning.
 */
export async function revokeApiKey(
  orgId: string,
  keyId: string,
  lockoutAcknowledged: boolean,
): Promise<RevokeOutcome> {
  if (!UUID_PATTERN.test(keyId)) return { status: "not-found" };

  return withTenant(orgId, async (client) => {
    const keyResult = await client.query<{ name: string }>(
      "select name from api_keys where id = $1 and revoked_at is null for update",
      [keyId],
    );
    const key = keyResult.rows.at(0);
    if (key === undefined) return { status: "not-found" };

    const countResult = await client.query<{ active: number }>(
      "select count(*)::int as active from api_keys where revoked_at is null",
    );
    const isLastActive = (countResult.rows.at(0)?.active ?? 0) <= 1;
    if (isLastActive && !lockoutAcknowledged) {
      return { status: "needs-lockout-confirmation", name: key.name };
    }

    await client.query(
      "update api_keys set revoked_at = now() where id = $1 and revoked_at is null",
      [keyId],
    );
    return { status: "revoked", name: key.name };
  });
}
