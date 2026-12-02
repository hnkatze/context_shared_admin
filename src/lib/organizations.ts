import { hashPassword } from "./auth";
import { withRoot } from "./db";

/** A slug is a name a human reads and a URL carries, so it stays in one shape. */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;
export const MAX_ORG_NAME_LENGTH = 120;
/** Short enough to type, long enough that the rate limiter is not the only defence. */
export const MIN_PASSWORD_LENGTH = 12;

export type OrgRow = {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly createdAt: Date;
};

/**
 * The whole directory, which is the one thing an organization session must never see and a
 * root session exists to see. Reads through the root door migration 0008 added.
 */
export async function listOrganizations(): Promise<readonly OrgRow[]> {
  return withRoot(async (client) => {
    const result = await client.query<{
      id: string;
      slug: string;
      name: string;
      created_at: Date;
    }>("select id, slug, name, created_at from organizations order by slug");
    return result.rows.map((row) => ({
      id: row.id,
      slug: row.slug,
      name: row.name,
      createdAt: row.created_at,
    }));
  });
}

export type OrganizationOutcome =
  | { readonly status: "created"; readonly id: string; readonly slug: string }
  | { readonly status: "invalid"; readonly error: string }
  | { readonly status: "taken"; readonly slug: string }
  | { readonly status: "failed"; readonly message: string };

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Organization and credential are created together by the database function, because an
 * organization nobody can enter is half an organization.
 */
export async function createOrganization(
  slug: string,
  name: string,
  password: string,
): Promise<OrganizationOutcome> {
  const trimmedSlug = slug.trim();
  const trimmedName = name.trim();

  if (!SLUG_PATTERN.test(trimmedSlug)) {
    return {
      status: "invalid",
      error: "The slug is lowercase letters, digits and dashes, starting with a letter or digit.",
    };
  }
  if (trimmedName === "" || trimmedName.length > MAX_ORG_NAME_LENGTH) {
    return { status: "invalid", error: `A name is required, up to ${MAX_ORG_NAME_LENGTH} characters.` };
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { status: "invalid", error: `The password needs at least ${MIN_PASSWORD_LENGTH} characters.` };
  }

  try {
    const id = await withRoot(async (client) => {
      const result = await client.query<{ id: string }>(
        "select app.create_organization($1, $2, $3) as id",
        [trimmedSlug, trimmedName, hashPassword(password)],
      );
      const row = result.rows[0];
      if (row === undefined) throw new Error("create_organization returned no id");
      return row.id;
    });
    return { status: "created", id, slug: trimmedSlug };
  } catch (error) {
    // The unique index on slug is the authority on "taken"; a pre-check would race.
    if (describe(error).includes("organizations_slug_key")) {
      return { status: "taken", slug: trimmedSlug };
    }
    return { status: "failed", message: describe(error) };
  }
}

export type RotateOutcome =
  | { readonly status: "rotated" }
  | { readonly status: "invalid"; readonly error: string }
  | { readonly status: "unknown-org" }
  | { readonly status: "failed"; readonly message: string };

/**
 * Rotating ends the old password for new logins. It does not end sessions already open
 * under it — those carry their org and the cookie key is the root's hash, not this one.
 */
export async function rotateOrgPassword(orgId: string, password: string): Promise<RotateOutcome> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { status: "invalid", error: `The password needs at least ${MIN_PASSWORD_LENGTH} characters.` };
  }
  try {
    const updated = await withRoot(async (client) => {
      const result = await client.query<{ updated: boolean }>(
        "select app.set_org_password($1, $2) as updated",
        [orgId, hashPassword(password)],
      );
      return result.rows[0]?.updated === true;
    });
    return updated ? { status: "rotated" } : { status: "unknown-org" };
  } catch (error) {
    return { status: "failed", message: describe(error) };
  }
}
