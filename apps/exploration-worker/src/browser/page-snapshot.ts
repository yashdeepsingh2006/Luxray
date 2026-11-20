import { createHash } from 'node:crypto';
import type { Page } from 'playwright';

export interface StructuralNode {
  readonly tag: string;
  readonly depth: number;
}

export interface PageSnapshot {
  readonly title: string | null;
  readonly links: readonly string[];
  readonly structure: readonly StructuralNode[];
  /**
   * True when a password input is rendered.
   *
   * This is the cheapest deterministic sign-in-wall signal: a page that asks
   * for a password and was reached without credentials is a gate, not content.
   */
  readonly hasPasswordField: boolean;
  /**
   * Body text of a JSON document, or null for anything else.
   *
   * API-first hosts answer with `application/json`. Chromium renders that in a
   * plain `<pre>`, so `links` is empty even when the payload points at every
   * other endpoint. The crawler mines this text instead of treating the page as
   * a dead end.
   */
  readonly jsonBody: string | null;
  /**
   * True when `jsonBody` was cut at `MAX_JSON_BODY_CHARS`.
   *
   * Truncated JSON cannot be parsed, so such a page is fingerprinted and
   * recorded but its links are not followed.
   */
  readonly jsonBodyTruncated: boolean;
}

/**
 * Structural fingerprint of a rendered document.
 *
 * Only element tags and their nesting depth are hashed: text, attributes,
 * classes and ids are discarded, because they differ between pages that render
 * from the same template. Two listing pages produced by one template therefore
 * share a fingerprint, which is how the crawler recognises a page it has
 * already understood without fetching its siblings forever.
 */
export function structuralFingerprint(structure: readonly StructuralNode[]): string {
  const canonical = structure.map((node) => `${node.depth}:${node.tag}`).join('|');
  return `sha256:${createHash('sha256').update(canonical).digest('hex')}`;
}

const MAX_NODES = 4_000;
const MAX_LINKS = 2_000;

/**
 * Upper bound on the JSON text carried out of the page, in characters.
 *
 * Roughly mirrors the capture engine's 2 MiB response-body budget. A larger
 * document is still fingerprinted (over the retained prefix) and recorded, but
 * its links are not mined, because half a JSON object is not parseable.
 */
const MAX_JSON_BODY_CHARS = 2 * 1024 * 1024;

/** Longer strings are payloads (tokens, blobs), not crawlable links. */
const MAX_LINK_LENGTH = 2_048;

/**
 * URLs a JSON document points at, in document order.
 *
 * The extracted values are candidates, not resolved URLs: relative paths are
 * returned as-is and go through the same canonicalization and scope filter as
 * anchors. Three shapes are rejected:
 *
 * - URI templates (`/repos/{owner}/{repo}`, `{?page,per_page}`) are patterns,
 *   not resources; fetching one would request a literal `{`.
 * - Strings containing whitespace are prose that mentions a URL.
 * - Values longer than `MAX_LINK_LENGTH` are payloads.
 *
 * Order follows the serialized document so two crawls of the same host queue
 * the same URLs in the same order.
 */
export function extractJsonLinks(jsonBody: string): readonly string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonBody);
  } catch {
    return [];
  }

  const links: string[] = [];
  const seen = new Set<string>();
  const stack: unknown[] = [parsed];

  while (stack.length > 0) {
    const value = stack.pop();

    if (Array.isArray(value)) {
      for (let index = value.length - 1; index >= 0; index -= 1) {
        stack.push(value[index]);
      }
      continue;
    }

    if (value !== null && typeof value === 'object') {
      const keys = Object.keys(value);
      for (let index = keys.length - 1; index >= 0; index -= 1) {
        const key = keys[index];
        if (key !== undefined) stack.push((value as Record<string, unknown>)[key]);
      }
      continue;
    }

    if (typeof value !== 'string') continue;
    const candidate = value.trim();
    if (!isJsonLinkCandidate(candidate)) continue;
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    links.push(candidate);
    if (links.length >= MAX_LINKS) break;
  }

  return links;
}

function isJsonLinkCandidate(value: string): boolean {
  if (value.length === 0 || value.length > MAX_LINK_LENGTH) return false;
  if (value.includes('{') || value.includes('}')) return false;
  if (/\s/.test(value)) return false;
  return /^https?:\/\//i.test(value) || value.startsWith('/');
}

/**
 * Content fingerprint of a JSON document.
 *
 * Every JSON response is rendered with the same `<pre>` wrapper, so
 * `structuralFingerprint` would call two unrelated endpoints duplicates. The
 * payload is the page here, so the payload is what gets hashed.
 */
export function jsonDocumentFingerprint(jsonBody: string): string {
  return `sha256:${createHash('sha256').update(jsonBody).digest('hex')}`;
}

/**
 * Reads the rendered page. The function passed to `evaluate` must be
 * self-contained: Playwright serializes it and runs it inside the browser, so
 * it cannot close over module scope.
 */
export async function readPageSnapshot(page: Page): Promise<PageSnapshot> {
  return page.evaluate(
    (limits: { maxNodes: number; maxLinks: number; maxJsonChars: number }) => {
      const SKIP = new Set([
        'script',
        'style',
        'noscript',
        'template',
        'svg',
        'path',
        'link',
        'meta',
        'head',
      ]);
      const structure: Array<{ tag: string; depth: number }> = [];

      const walk = (element: Element, depth: number): void => {
        if (structure.length >= limits.maxNodes) return;
        const tag = element.tagName.toLowerCase();
        if (SKIP.has(tag)) return;
        structure.push({ tag, depth });
        for (const child of Array.from(element.children)) {
          walk(child, depth + 1);
          if (structure.length >= limits.maxNodes) return;
        }
      };

      if (document.body) walk(document.body, 0);

      const links: string[] = [];
      const anchors = document.querySelectorAll('a[href]');
      for (const anchor of Array.from(anchors)) {
        if (links.length >= limits.maxLinks) break;
        const href = (anchor as HTMLAnchorElement).href;
        if (href) links.push(href);
      }

      const passwordInput = document.querySelector('input[type="password"]');
      const hasPasswordField =
        passwordInput !== null &&
        Array.from(passwordInput.getClientRects()).some(
          (rect) => rect.width > 0 && rect.height > 0,
        );

      // Chromium wraps a JSON response in a single `<pre>`, so `textContent` is
      // the exact payload. The second child the viewer appends carries no text.
      const isJson = document.contentType.toLowerCase().includes('json');
      const jsonText = isJson && document.body ? (document.body.textContent ?? '') : null;
      const jsonBody =
        jsonText === null ? null : jsonText.slice(0, limits.maxJsonChars);
      const jsonBodyTruncated =
        jsonText !== null && jsonText.length > limits.maxJsonChars;

      return {
        title: document.title.length > 0 ? document.title : null,
        links,
        structure,
        hasPasswordField,
        jsonBody,
        jsonBodyTruncated,
      };
    },
    { maxNodes: MAX_NODES, maxLinks: MAX_LINKS, maxJsonChars: MAX_JSON_BODY_CHARS },
  );
}
