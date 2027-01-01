import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseEnv } from 'node:util';

/**
 * Loads the nearest `.env` file before configuration is read.
 *
 * The documented setup is `cp apps/api/.env.example apps/api/.env`, but the
 * API can also run from the repository root (`cp apps/api/.env.example .env`)
 * or another working directory, so a single relative path would miss the
 * file. We try, in order:
 *
 *   1. `LUXRAY_ENV_FILE` when set (absolute or relative to cwd)
 *   2. `<cwd>/.env`                 — when run from the repository root
 *   3. `<cwd>/../../.env`           — when run from `apps/api`
 *
 * Variables already present in the target environment always win, so a
 * deployment that exports `DATABASE_URL` cannot be silently redirected by a
 * stray file.
 *
 * Parsing uses Node's built-in `util.parseEnv` rather than
 * `process.loadEnvFile`, because the latter writes to the real process object
 * and cannot be exercised from a test sandbox.
 *
 * Returns the path that was loaded, or null when no file was found. A missing
 * file is not an error: containers and CI normally provide real environment
 * variables instead.
 */
export function loadEnvironment(
  cwd: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const explicit = env.LUXRAY_ENV_FILE?.trim();
  const candidates = explicit
    ? [path.resolve(cwd, explicit)]
    : [path.join(cwd, '.env'), path.resolve(cwd, '..', '..', '.env')];

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
      continue;
    }

    const content = fs.readFileSync(candidate, 'utf8');
    // Windows editors (Notepad, PowerShell's `-Encoding utf8`) prepend a BOM,
    // which would otherwise become part of the first key name.
    const parsed = parseEnv(content.charCodeAt(0) === 0xfeff ? content.slice(1) : content);
    for (const [key, value] of Object.entries(parsed)) {
      if (env[key] === undefined) {
        env[key] = value;
      }
    }
    return candidate;
  }

  return null;
}
