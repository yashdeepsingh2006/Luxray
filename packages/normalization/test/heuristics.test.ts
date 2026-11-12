import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SegmentClassifier } from '../dist/index.js';

describe('SegmentClassifier — Table-Driven Heuristic Tests', () => {
  interface TestCase {
    segment: string;
    prev?: string;
    expectedDynamic: boolean;
    expectedKind?: string;
    description: string;
  }

  const cases: TestCase[] = [
    // 1. Numeric IDs
    { segment: '123', expectedDynamic: true, expectedKind: 'numeric', description: 'Small integer ID' },
    { segment: '4567890', expectedDynamic: true, expectedKind: 'numeric', description: 'Large integer ID' },
    { segment: '0', expectedDynamic: true, expectedKind: 'numeric', description: 'Zero integer' },

    // 2. UUIDs
    {
      segment: '550e8400-e29b-41d4-a716-446655440000',
      expectedDynamic: true,
      expectedKind: 'uuid',
      description: 'Standard lowercase UUID v4',
    },
    {
      segment: 'C56A4180-65AA-42EC-A945-5FD21DEC0538',
      expectedDynamic: true,
      expectedKind: 'uuid',
      description: 'Uppercase UUID',
    },

    // 3. ULIDs
    {
      segment: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      expectedDynamic: true,
      expectedKind: 'ulid',
      description: '26-character Base32 ULID',
    },

    // 4. MongoDB ObjectIds
    {
      segment: '507f1f77bcf86cd799439011',
      expectedDynamic: true,
      expectedKind: 'objectid',
      description: '24-character hexadecimal MongoDB ObjectId',
    },

    // 5. Hex Hashes
    {
      segment: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
      expectedDynamic: true,
      expectedKind: 'hex',
      description: '40-character Git/SHA-1 commit hash',
    },

    // 6. Prefixed Identifiers
    {
      segment: 'ORD-2026-001',
      expectedDynamic: true,
      expectedKind: 'prefixed',
      description: 'Order ticket style prefixed identifier',
    },
    {
      segment: 'cus_123456789',
      expectedDynamic: true,
      expectedKind: 'prefixed',
      description: 'Stripe customer style prefixed identifier',
    },
    {
      segment: 'INV-2023-99',
      expectedDynamic: true,
      expectedKind: 'prefixed',
      description: 'Invoice prefixed identifier',
    },

    // 7. Slugs
    {
      segment: 'how-to-build-apis',
      expectedDynamic: true,
      expectedKind: 'slug',
      description: '3-word hyphenated slug',
    },
    {
      segment: 'my-first-post-2026',
      expectedDynamic: true,
      expectedKind: 'slug',
      description: 'Multi-word slug with numbers',
    },
    {
      segment: 'tech-news',
      prev: 'posts',
      expectedDynamic: true,
      expectedKind: 'slug',
      description: '2-word slug under posts collection',
    },

    // 8. Alphanumeric Hashids
    {
      segment: 'abc123',
      expectedDynamic: true,
      expectedKind: 'hashid',
      description: 'Mixed alphanumeric short ID',
    },
    {
      segment: 'usr88a99',
      expectedDynamic: true,
      expectedKind: 'hashid',
      description: 'Mixed hashid with letters and numbers',
    },

    // 9. API Versions (MUST be static)
    { segment: 'v1', expectedDynamic: false, description: 'v1 version segment' },
    { segment: 'v2', expectedDynamic: false, description: 'v2 version segment' },
    { segment: 'v1.0', expectedDynamic: false, description: 'v1.0 decimal version' },
    { segment: 'v2023-01-01', expectedDynamic: false, description: 'Date-based API version' },
    { segment: 'v1beta1', expectedDynamic: false, description: 'Pre-release API version' },

    // 10. Reserved Static Keywords (MUST be static)
    { segment: 'api', expectedDynamic: false, description: 'API root keyword' },
    { segment: 'users', expectedDynamic: false, description: 'Users collection' },
    { segment: 'products', expectedDynamic: false, description: 'Products collection' },
    { segment: 'login', expectedDynamic: false, description: 'Login action' },
    { segment: 'logout', expectedDynamic: false, description: 'Logout action' },
    { segment: 'status', expectedDynamic: false, description: 'Status keyword' },
    { segment: 'health', expectedDynamic: false, description: 'Health keyword' },
    { segment: 'me', expectedDynamic: false, description: 'Self/me keyword' },
    { segment: 'search', expectedDynamic: false, description: 'Search action' },
    { segment: 'active', expectedDynamic: false, description: 'Active filter' },
    { segment: 'export', expectedDynamic: false, description: 'Export action' },
    { segment: 'favicon.ico', expectedDynamic: false, description: 'Static asset filename' },
  ];

  for (const tc of cases) {
    it(tc.description, () => {
      const result = SegmentClassifier.classify(tc.segment, tc.prev);
      assert.equal(
        result.isDynamic,
        tc.expectedDynamic,
        `Segment "${tc.segment}" expected isDynamic=${tc.expectedDynamic}, got ${result.isDynamic}`
      );
      if (tc.expectedKind) {
        assert.equal(
          result.kind,
          tc.expectedKind,
          `Segment "${tc.segment}" expected kind=${tc.expectedKind}, got ${result.kind}`
        );
      }
    });
  }
});
