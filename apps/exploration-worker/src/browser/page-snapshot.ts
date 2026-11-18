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
 * Reads the rendered page. The function passed to `evaluate` must be
 * self-contained: Playwright serializes it and runs it inside the browser, so
 * it cannot close over module scope.
 */
export async function readPageSnapshot(page: Page): Promise<PageSnapshot> {
  return page.evaluate(
    (limits: { maxNodes: number; maxLinks: number }) => {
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

      return {
        title: document.title.length > 0 ? document.title : null,
        links,
        structure,
        hasPasswordField,
      };
    },
    { maxNodes: MAX_NODES, maxLinks: MAX_LINKS },
  );
}
