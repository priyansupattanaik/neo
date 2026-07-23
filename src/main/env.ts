import * as fs from "fs";
import * as path from "path";

/**
 * Load project `.env` into a map and merge into process.env (without
 * overwriting variables already set in the OS environment).
 * Keys are managed only via .env — not the UI.
 */
export function loadDotEnv(cwd: string): Record<string, string> {
  return loadDotEnvFile(path.join(cwd, ".env"));
}

/** Load one explicit env file. Process/OS variables still take precedence. */
export function loadDotEnvFile(envPath: string): Record<string, string> {
  const values: Record<string, string> = {};

  if (fs.existsSync(envPath)) {
    for (const rawLine of fs.readFileSync(envPath, "utf-8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;

      const eq = line.indexOf("=");
      if (eq < 0) continue;

      const key = line.slice(0, eq).trim();
      let value = line.slice(eq + 1).trim();

      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }

    values[key] = value;
      // Later loadDotEnvFile callers can pass force via process.env overwrite for selected keys.
      // Default: file fills gaps; OS/process env wins if already set.
      if (process.env[key] === undefined || process.env[key] === "") {
        process.env[key] = value;
      }
    }
  }

  return values;
}

/** Snapshot of process.env as string map (after loadDotEnv). */
export function envSnapshot(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

export function parseEnvBoolean(
  value: string | undefined,
  fallback: boolean,
  key = "boolean setting"
): boolean {
  if (value === undefined || value === "") return fallback;
  if (/^(1|true|yes|on)$/i.test(value.trim())) return true;
  if (/^(0|false|no|off)$/i.test(value.trim())) return false;
  throw new Error(`Invalid configuration ${key}: expected true or false`);
}
