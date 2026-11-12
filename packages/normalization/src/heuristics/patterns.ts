/**
 * Regular expressions and validation patterns for dynamic identifier detection.
 */

// Pure integer ID (e.g. "123", "4567890")
export const NUMERIC_ID_REGEX = /^\d+$/;

// Standard UUID (v1-v5, case-insensitive)
export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Relaxed UUID (any 8-4-4-4-12 hex string)
export const RELAXED_UUID_REGEX =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// ULID (26-character Crockford's Base32)
export const ULID_REGEX = /^[0-9A-HJ-KM-NP-Za-km-np-z]{26}$/;

// MongoDB ObjectId (24 hex characters)
export const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

// Generic long hex hash (16, 32, 40, or 64 hex characters, with at least one digit to avoid all-letter words)
export const HEX_HASH_REGEX = /^(?=.*\d)[0-9a-fA-F]{16,64}$/;

// Prefixed identifier (e.g. "cus_12345", "ch_1A2b3C", "ORD-2026-001", "INV-2023-99", "USR_8899")
export const PREFIXED_ID_REGEX = /^[a-zA-Z]{2,6}[-_][a-zA-Z0-9]+(-[0-9]+)*$/;

// Slug pattern (words joined by hyphens)
export const SLUG_REGEX = /^[a-z0-9]+(-[a-z0-9]+)+$/i;

// Hashid / Short alphanumeric mixed identifier (length 6 to 16, must contain both letters and numbers)
export const HASHID_REGEX = /^(?=.*[a-zA-Z])(?=.*\d)[a-zA-Z0-9_-]{6,20}$/;

// Version pattern: e.g. "v1", "v2", "v1.0", "v2023-01-01", "v1beta1"
export const VERSION_REGEX = /^v\d+(\.\d+)?([a-zA-Z]+[0-9]*)?(-[a-zA-Z0-9]+)*$/i;
