/**
 * Structured breakdown of a parsed and cleaned URL.
 */
export interface ParsedUrl {
  readonly rawUrl: string;
  readonly protocol: string;
  readonly hostname: string;
  readonly port: string;
  readonly origin: string;
  readonly rawPath: string;
  readonly cleanPath: string;
  readonly segments: readonly string[];
  readonly searchParams: ReadonlyMap<string, readonly string[]>;
  readonly fragment?: string;
}

