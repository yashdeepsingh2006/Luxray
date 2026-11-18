import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CapturedTransaction, HttpHeaders } from '@luxray/shared';
import type { ExplorationRun } from '../crawl/types.js';

/** Headers whose values must never be persisted in a run artifact. */
const SENSITIVE_HEADERS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'proxy-authorization',
  'x-api-key',
  'x-auth-token',
  'x-csrf-token',
]);

const DEFAULT_BODY_BUDGET_BYTES = 32 * 1024 * 1024;
const OMITTED_BODY = '[body omitted: artifact size budget reached]';

export interface ArtifactOptions {
  /** Keep credential-bearing headers verbatim. Off by default. */
  readonly includeSecrets?: boolean;
  /** Total response body bytes persisted before bodies are dropped. */
  readonly bodyBudgetBytes?: number;
  /**
   * Literal values scrubbed from every persisted string: passwords typed into
   * a sign-in form, mostly. Applied even when `includeSecrets` is set, because
   * a known secret is never evidence worth keeping.
   */
  readonly secrets?: readonly string[];
}

/** Shorter values are ignored: scrubbing "a" would mangle the whole artifact. */
const MIN_SECRET_LENGTH = 4;
const REDACTED = '[redacted]';

export interface ArtifactPaths {
  readonly dir: string;
  readonly runFile: string;
  readonly pagesFile: string;
  readonly transactionsFile: string;
}

/**
 * Writes the evidence for one run to disk.
 *
 * Until observation ingestion exists (Milestone 6) the artifacts are the only
 * durable record of what was crawled, so they are written as plain JSON beside
 * each other: `run.json` for the summary, `pages.json` for every observation and
 * `transactions.json` for the captured network traffic.
 *
 * Credentials are stripped before writing. Keeping them would turn a folder of
 * debugging output into a secret store.
 */
export async function writeRunArtifacts(
  dir: string,
  outcome: { run: ExplorationRun; transactions: readonly CapturedTransaction[] },
  options?: ArtifactOptions,
): Promise<ArtifactPaths> {
  await mkdir(dir, { recursive: true });

  const paths: ArtifactPaths = {
    dir,
    runFile: join(dir, 'run.json'),
    pagesFile: join(dir, 'pages.json'),
    transactionsFile: join(dir, 'transactions.json'),
  };

  const transactions = redactTransactions(outcome.transactions, options);
  const secrets = usableSecrets(options?.secrets);

  await Promise.all([
    // The file records the directory it lives in, so a bundle copied away from
    // the workspace still says where it was produced.
    writeJson(paths.runFile, scrubValue({ ...outcome.run.summary, artifactDir: dir }, secrets)),
    writeJson(paths.pagesFile, scrubValue(outcome.run.pages, secrets)),
    writeJson(paths.transactionsFile, scrubValue(transactions, secrets)),
  ]);

  return paths;
}

export function redactTransactions(
  transactions: readonly CapturedTransaction[],
  options?: ArtifactOptions,
): CapturedTransaction[] {
  const budget = new Budget(options);
  const secrets = usableSecrets(options?.secrets);

  return transactions.map((transaction) => {
    const redacted =
      options?.includeSecrets === true
        ? transaction
        : {
            ...transaction,
            request: {
              ...transaction.request,
              headers: redactHeaders(transaction.request.headers),
            },
            ...(transaction.response
              ? {
                  response: {
                    ...transaction.response,
                    headers: redactHeaders(transaction.response.headers),
                  },
                }
              : {}),
          };

    return scrubValue(limitBody(redacted, budget), secrets);
  });
}

function usableSecrets(secrets: readonly string[] | undefined): readonly string[] {
  if (!secrets) return [];
  return secrets.filter((secret) => secret.length >= MIN_SECRET_LENGTH);
}

/** Deep copy with every known secret replaced, including request post data. */
function scrubValue<T>(value: T, secrets: readonly string[]): T {
  return scrubUnknown(value, secrets) as T;
}

function scrubUnknown(value: unknown, secrets: readonly string[]): unknown {
  if (secrets.length === 0) return value;
  if (typeof value === 'string') {
    let scrubbed = value;
    for (const secret of secrets) {
      scrubbed = scrubbed.split(secret).join(REDACTED);
    }
    return scrubbed;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubUnknown(item, secrets));
  }
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      result[key] = scrubUnknown(entry, secrets);
    }
    return result;
  }
  return value;
}

function redactHeaders(headers: HttpHeaders): HttpHeaders {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    result[name] = SENSITIVE_HEADERS.has(name.toLowerCase()) ? '[redacted]' : value;
  }
  return result;
}

class Budget {
  private remaining: number;

  public constructor(options?: ArtifactOptions) {
    this.remaining = options?.bodyBudgetBytes ?? DEFAULT_BODY_BUDGET_BYTES;
  }

  public take(bytes: number): boolean {
    if (bytes > this.remaining) return false;
    this.remaining -= bytes;
    return true;
  }
}

/** Drops bodies once the artifact budget is spent, keeping the metadata. */
function limitBody(transaction: CapturedTransaction, budget: Budget): CapturedTransaction {
  const body = transaction.response?.body;
  if (!transaction.response || typeof body !== 'string' || body.length === 0) {
    return transaction;
  }
  if (budget.take(Buffer.byteLength(body, 'utf8'))) return transaction;

  return {
    ...transaction,
    response: {
      ...transaction.response,
      body: OMITTED_BODY,
      bodyEncoding: 'utf-8',
      bodyTruncated: true,
    },
  };
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}
