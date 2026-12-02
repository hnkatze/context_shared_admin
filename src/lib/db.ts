import pg from "pg";
import type { PoolClient } from "pg";
import { readEnv } from "./env";

/**
 * One connection per function instance. Vercel runs many isolated instances and
 * a larger pool per instance exhausts Postgres; CONTEXT_SHARED_DATABASE_URL must
 * point at a transaction-mode pooler, never at the direct connection.
 */
const pool = new pg.Pool({
  connectionString: readEnv("CONTEXT_SHARED_DATABASE_URL"),
  max: 1,
});

/**
 * set_config's third argument scopes the value to this transaction, which is
 * also what makes it safe under transaction-mode pooling: a session-scoped
 * setting would leak one tenant's id onto the next request sharing the backend.
 */
export async function withTenant<TResult>(
  orgId: string,
  run: (client: PoolClient) => Promise<TResult>,
): Promise<TResult> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.current_org_id', $1, true)", [orgId]);
    const result = await run(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * The organization's stored password hash, read through the SECURITY DEFINER function
 * migration 0006 added. This runs before any tenant is known — that is the whole point —
 * so it cannot go through withTenant, and app.org_credentials carries no RLS because no
 * role that could read the table directly gets the privilege.
 *
 * Returns null for an unknown organization; the caller must spend the same time either
 * way, or the duration of a failed login tells an attacker which ids are real.
 */
export async function orgCredential(orgId: string): Promise<string | null> {
  const result = await pool.query<{ password_hash: string }>(
    "select password_hash from app.panel_org_credentials($1)",
    [orgId],
  );
  return result.rows[0]?.password_hash ?? null;
}

/**
 * A root transaction: no tenant, and the flag migration 0008 reads. Read-only on the
 * organization directory — writes still go through the definer functions of 0006, which is
 * why this is its own helper and not a parameter of withTenant.
 */
export async function withRoot<TResult>(
  run: (client: PoolClient) => Promise<TResult>,
): Promise<TResult> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.panel_role', 'root', true)");
    const result = await run(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
