/** Vercel injects into process.env; `astro dev` injects into import.meta.env. Both matter. */
export function readEnv(name: string): string {
  const fromProcess = process.env[name];
  const fromVite = (import.meta.env as Record<string, string | undefined>)[name];
  const value = fromProcess ?? fromVite;
  if (value === undefined || value === "") {
    throw new Error(`Missing environment variable ${name}`);
  }
  return value;
}

/**
 * For configuration the panel can live without. A missing required variable is a broken
 * deployment and throws; a missing optional one means "this panel has nothing to say about
 * it", and the page that uses it decides what to render instead of failing.
 */
export function readOptionalEnv(name: string): string | null {
  const fromProcess = process.env[name];
  const fromVite = (import.meta.env as Record<string, string | undefined>)[name];
  const value = fromProcess ?? fromVite;
  return value === undefined || value === "" ? null : value;
}
