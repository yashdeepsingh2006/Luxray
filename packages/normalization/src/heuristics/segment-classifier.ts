import {
  NUMERIC_ID_REGEX,
  UUID_REGEX,
  RELAXED_UUID_REGEX,
  ULID_REGEX,
  OBJECT_ID_REGEX,
  HEX_HASH_REGEX,
  PREFIXED_ID_REGEX,
  SLUG_REGEX,
  HASHID_REGEX,
} from './patterns.js';
import { isReservedStaticSegment } from './static-words.js';

export type DynamicSegmentKind =
  | 'numeric'
  | 'uuid'
  | 'ulid'
  | 'objectid'
  | 'hex'
  | 'prefixed'
  | 'slug'
  | 'hashid';

export interface SegmentClassification {
  readonly isDynamic: boolean;
  readonly kind?: DynamicSegmentKind;
  readonly confidence: number; // 0.0 to 1.0
}

/**
 * Deterministically classifies an individual path segment as static or dynamic.
 * Follows conservative heuristics to prevent false-positive route merging.
 */
export class SegmentClassifier {
  public static classify(
    segment: string,
    previousSegment?: string
  ): SegmentClassification {
    const trimmed = segment.trim();

    // 1. Empty or whitespace-only is never dynamic
    if (trimmed.length === 0) {
      return { isDynamic: false, confidence: 1.0 };
    }

    // 2. Reserved static words and API version strings are strictly static
    if (isReservedStaticSegment(trimmed)) {
      return { isDynamic: false, confidence: 1.0 };
    }

    // 3. Numeric ID (e.g. "123", "4567890")
    if (NUMERIC_ID_REGEX.test(trimmed)) {
      return { isDynamic: true, kind: 'numeric', confidence: 1.0 };
    }

    // 4. Standard or Relaxed UUID
    if (UUID_REGEX.test(trimmed) || RELAXED_UUID_REGEX.test(trimmed)) {
      return { isDynamic: true, kind: 'uuid', confidence: 1.0 };
    }

    // 5. ULID (26-character Base32)
    if (ULID_REGEX.test(trimmed)) {
      return { isDynamic: true, kind: 'ulid', confidence: 0.95 };
    }

    // 6. MongoDB ObjectId (24 hex characters)
    if (OBJECT_ID_REGEX.test(trimmed)) {
      return { isDynamic: true, kind: 'objectid', confidence: 0.95 };
    }

    // 7. Generic Hex Hash (16-64 hex chars with digits)
    if (HEX_HASH_REGEX.test(trimmed)) {
      return { isDynamic: true, kind: 'hex', confidence: 0.9 };
    }

    // 8. Prefixed ID (e.g. "cus_12345", "ORD-2026-001", "INV-2023-99", "USR_8899")
    // Explicitly targets:
    // a) Underscore-separated IDs (e.g. Stripe "cus_12345", "ch_1A2b3C")
    // b) Uppercase business prefixes with numeric suffixes (e.g. "ORD-2026-001", "INV-2023-99")
    if (
      /^[a-zA-Z]{2,6}_[a-zA-Z0-9]+$/.test(trimmed) ||
      /^[A-Z]{2,6}-\d+(-\d+)*$/.test(trimmed)
    ) {
      return { isDynamic: true, kind: 'prefixed', confidence: 0.95 };
    }

    // 9. Slug (e.g. "how-to-build-apis", "my-first-post-2026", "tech-news")
    // Hyphenated string with 3+ parts, OR 2+ parts when preceded by a resource collection
    if (SLUG_REGEX.test(trimmed)) {
      const parts = trimmed.split('-');
      if (parts.length >= 3) {
        return { isDynamic: true, kind: 'slug', confidence: 0.85 };
      }
      if (
        previousSegment &&
        /^(posts|articles|blogs|stories|topics|categories|items)$/i.test(previousSegment)
      ) {
        return { isDynamic: true, kind: 'slug', confidence: 0.85 };
      }
    }

    // Fallback prefixed ID for general kebab with digits (e.g. "usr-12345")
    if (PREFIXED_ID_REGEX.test(trimmed) && /\d/.test(trimmed)) {
      return { isDynamic: true, kind: 'prefixed', confidence: 0.9 };
    }

    // 10. Alphanumeric mixed ID / Hashid (e.g. "abc123", "usr88a99")
    // Length between 6 and 20, must have both letters and numbers
    if (HASHID_REGEX.test(trimmed)) {
      return { isDynamic: true, kind: 'hashid', confidence: 0.8 };
    }

    // Default fallback: preserve segment as static
    return { isDynamic: false, confidence: 0.9 };
  }
}
