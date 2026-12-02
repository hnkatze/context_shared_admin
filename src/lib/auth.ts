import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { readEnv } from "./env";

export const SESSION_COOKIE = "panel_session";

const SESSION_TTL_SECONDS = 12 * 60 * 60;
const WINDOW_MS = 15 * 60 * 1000;
const ATTEMPTS_PER_CLIENT = 10;
const ATTEMPTS_GLOBAL = 50;
const MAX_TRACKED_CLIENTS = 10_000;

// Must match what scripts/hash-password.mjs emits.
const KEY_BYTES = 32;
const MIN_SALT_BYTES = 16;

/**
 * Whose session it is. There are two kinds and no third: the super admin, whose
 * credential is configuration, and an organization, whose credential is a row. A
 * session names which one it is, because every page decides what to show from it.
 *
 * A root session may carry `actingOrgId`: the board it is currently looking at. That
 * lives inside the signed payload rather than in a second cookie, on purpose — "acting
 * as" is a capability, and a capability that can be set by hand is not one.
 */
export type SessionKind =
  | { readonly kind: "root"; readonly actingOrgId?: string }
  | { readonly kind: "org"; readonly orgId: string };

type ScryptHash = {
  readonly salt: Buffer;
  readonly key: Buffer;
  readonly cost: number;
  readonly blockSize: number;
  readonly parallelization: number;
};

/**
 * Encoded as `scrypt:N:r:p:saltBase64:keyBase64`, which scripts/hash-password.mjs emits.
 * The separator is a colon and not the conventional `$` because Vite expands `$1`/`$8`
 * in a .env file, which silently truncates the hash before it ever reaches this parser.
 */
function positiveInteger(raw: string | undefined, field: string, label: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} carries a non-positive ${field} parameter`);
  }
  return value;
}

function parseHash(encoded: string, label: string): ScryptHash {
  const parts = encoded.split(":");
  const [scheme, cost, blockSize, parallelization, encodedSalt, encodedKey] = parts;
  if (parts.length !== 6 || scheme !== "scrypt") {
    throw new Error(`${label} is not in the scrypt:N:r:p:salt:key format`);
  }

  const salt = Buffer.from(encodedSalt ?? "", "base64");
  const key = Buffer.from(encodedKey ?? "", "base64");
  // Buffer.from drops invalid base64 silently, so a mangled hash decodes to a short or
  // empty key. Deriving that many bytes still compares equal, which would accept every
  // password: the boundary parse has to fail closed on length.
  if (key.length !== KEY_BYTES || salt.length < MIN_SALT_BYTES) {
    throw new Error(`${label} has a truncated or malformed salt or key`);
  }

  return {
    salt,
    key,
    cost: positiveInteger(cost, "N", label),
    blockSize: positiveInteger(blockSize, "r", label),
    parallelization: positiveInteger(parallelization, "p", label),
  };
}

function derive(password: string, expected: ScryptHash): Buffer {
  return scryptSync(password.normalize("NFKC"), expected.salt, expected.key.length, {
    N: expected.cost,
    r: expected.blockSize,
    p: expected.parallelization,
    maxmem: 256 * expected.cost * expected.blockSize,
  });
}

/**
 * Compares a password against any stored hash. Throws when the hash is malformed —
 * that is a deployment problem, not a wrong guess — and returns false for a mismatch.
 */
export function verifyAgainst(password: string, encoded: string, label: string): boolean {
  const expected = parseHash(encoded, label);
  return timingSafeEqual(derive(password, expected), expected.key);
}

// The parameters scripts/hash-password.mjs uses; a hash from either path is interchangeable.
const HASH_COST = 16_384;
const HASH_BLOCK_SIZE = 8;
const HASH_PARALLELIZATION = 1;

/**
 * Produces the same encoding scripts/hash-password.mjs emits, so one parser reads both.
 * The panel needs it to mint an organization's password, which the operator types once and
 * never sees again: only this hash is stored.
 */
export function hashPassword(password: string): string {
  const salt = randomBytes(MIN_SALT_BYTES);
  const key = scryptSync(password.normalize("NFKC"), salt, KEY_BYTES, {
    N: HASH_COST,
    r: HASH_BLOCK_SIZE,
    p: HASH_PARALLELIZATION,
    maxmem: 256 * HASH_COST * HASH_BLOCK_SIZE,
  });
  return [
    "scrypt",
    HASH_COST,
    HASH_BLOCK_SIZE,
    HASH_PARALLELIZATION,
    salt.toString("base64"),
    key.toString("base64"),
  ].join(":");
}

/** The super admin's id is configuration, like its password. No row can grant or revoke it. */
function rootId(): string {
  return readEnv("PANEL_ROOT_ID");
}

/**
 * Whether this id is the configured super admin's. False — never a throw — when the
 * environment has no root id configured, so an org login still works on a deployment
 * that has not set one: a missing root is a missing door, not a broken panel.
 */
export function isRootId(id: string): boolean {
  try {
    return id.trim() === rootId().trim();
  } catch {
    return false;
  }
}

/**
 * True only when the id is the configured one and the password matches its hash.
 * The id comparison is timing-safe too: ids are not secret, but a comparison that
 * returns early is the habit that leaks which half of a guess was right.
 */
export function verifyRoot(id: string, password: string): boolean {
  const expectedId = Buffer.from(rootId().normalize("NFKC"), "utf8");
  const candidateId = Buffer.from(id.normalize("NFKC").trim(), "utf8");
  const idMatches =
    candidateId.length === expectedId.length && timingSafeEqual(candidateId, expectedId);
  // The password is checked even when the id is wrong, so the answer takes the same
  // time either way.
  const passwordMatches = verifyAgainst(password, readEnv("PANEL_PASSWORD_HASH"), "PANEL_PASSWORD_HASH");
  return idMatches && passwordMatches;
}

/**
 * An id that is not the super admin's is an organization id, and an organization
 * that does not exist must cost the same as one that does: this runs the same scrypt
 * work against a fixed hash and throws the answer away. Without it, "how long did
 * that take" tells an attacker which organization ids are real.
 */
export function burnPasswordCheck(password: string): void {
  try {
    verifyAgainst(password, readEnv("PANEL_LOGIN_DECOY_HASH"), "PANEL_LOGIN_DECOY_HASH");
  } catch {
    // A missing decoy is not a login failure: the point is the work, not the answer.
    derive(password, {
      salt: Buffer.alloc(MIN_SALT_BYTES, 7),
      key: Buffer.alloc(KEY_BYTES, 0),
      cost: 16_384,
      blockSize: 8,
      parallelization: 1,
    });
  }
}

/**
 * The password hash is part of the MAC key, so rotating the root password invalidates
 * every outstanding session without keeping a session store to revoke against. Rotating
 * an organization's password does not: those sessions carry their org, and revoking one
 * means revoking the session, not the credential. Written down because it is a real gap.
 */
function sign(payload: string): string {
  const key = `${readEnv("PANEL_SESSION_SECRET")}:${readEnv("PANEL_PASSWORD_HASH")}`;
  return createHmac("sha256", key).update(payload).digest("base64url");
}

export type Session = {
  readonly value: string;
  readonly maxAge: number;
};

export function issueSession(kind: SessionKind): Session {
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const payload = Buffer.from(
    JSON.stringify({ exp: expiresAt, ...kind }),
    "utf8",
  ).toString("base64url");
  return { value: `${payload}.${sign(payload)}`, maxAge: SESSION_TTL_SECONDS };
}

function decodePayload(payload: string): (SessionKind & { readonly exp: number }) | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof decoded !== "object" || decoded === null) return null;
  if (!("exp" in decoded) || typeof decoded.exp !== "number" || !Number.isFinite(decoded.exp)) {
    return null;
  }
  const exp = decoded.exp;
  if (!("kind" in decoded)) return null;

  if (decoded.kind === "root") {
    if (!("actingOrgId" in decoded) || decoded.actingOrgId === undefined) {
      return { exp, kind: "root" };
    }
    if (typeof decoded.actingOrgId !== "string") return null;
    return { exp, kind: "root", actingOrgId: decoded.actingOrgId };
  }
  if (decoded.kind === "org") {
    if (!("orgId" in decoded) || typeof decoded.orgId !== "string") return null;
    return { exp, kind: "org", orgId: decoded.orgId };
  }
  return null;
}

/**
 * Signature is checked before the payload is trusted, and the payload is checked for
 * shape before any page reads it. A cookie minted by the previous release carries no
 * kind, so it fails here and the operator signs in again — which is the right answer
 * for a change that decides what a session may see.
 */
export function readSession(token: string | undefined): (SessionKind & { readonly exp: number }) | null {
  if (token === undefined) return null;
  const separator = token.indexOf(".");
  if (separator <= 0) return null;
  const payload = token.slice(0, separator);
  const signature = Buffer.from(token.slice(separator + 1), "base64url");

  // sign() reads the environment, so missing login config throws here. The guard runs on
  // every request: it must fail closed and let /login explain, not 500 the whole panel.
  let expected: Buffer;
  try {
    expected = Buffer.from(sign(payload), "base64url");
  } catch (error) {
    console.error("session check failed", error);
    return null;
  }

  if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return null;
  const session = decodePayload(payload);
  if (session === null) return null;
  return session.exp > Math.floor(Date.now() / 1000) ? session : null;
}

export function isSessionValid(token: string | undefined): boolean {
  return readSession(token) !== null;
}

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

function consume(key: string, limit: number, now: number): boolean {
  const bucket = buckets.get(key);
  if (bucket === undefined || now >= bucket.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

function pruneExpired(now: number): void {
  for (const [key, bucket] of buckets) {
    if (now >= bucket.resetAt) buckets.delete(key);
  }
}

/**
 * Best effort only: serverless instances are isolated, so this caps attempts per instance
 * rather than per deployment. It is still the entire brute-force defence, and it is why a
 * second kind of id does not widen the door: the budget is per client, not per id.
 */
export function allowLoginAttempt(client: string): boolean {
  const now = Date.now();
  if (buckets.size > MAX_TRACKED_CLIENTS) pruneExpired(now);
  // A client that is already throttled must stop charging the shared budget, or 50 requests
  // from one attacker would lock the only operator out of the only way in.
  if (!consume(`client:${client}`, ATTEMPTS_PER_CLIENT, now)) return false;
  return consume("global", ATTEMPTS_GLOBAL, now);
}
