# Progressive Multi-Observation Path Clustering Specification

## 1. Problem Context

In single-observation URL normalization, heuristics rely on structural signatures (numeric IDs, UUIDs, ULIDs, hex hashes, kebab slugs, or prefixed strings like `cus_12345` or `ORD-2026-001`).

However, certain real-world APIs use single-word alphanumeric identifiers or arbitrary custom slugs without hyphens or numbers:
```text
GET /api/stores/downtown
GET /api/stores/uptown
GET /api/stores/suburbs
GET /api/users/johndoe
GET /api/users/alicesmith
```

On a single observation, a path segment like `downtown` or `johndoe` looks identical to a static sub-resource action (like `/users/active` or `/users/me`). Applying aggressive regex heuristics on single observations leads to dangerous **false-positive merging** (e.g., misclassifying `/users/active` as `/users/:id`).

---

## 2. Progressive Clustering Concept

Progressive Multi-Observation Clustering solves this by tracking structural variance over time across multiple HTTP transactions.

Instead of deciding whether a segment is dynamic from one request in isolation:
1. The engine records path segments into an in-memory **Path Tree (Trie)**.
2. For each parent route prefix (e.g. `/api/stores/*` at depth 2), it tracks:
   - Total request count $N$.
   - Set of distinct segment values $\{ v_1, v_2, \dots, v_k \}$.
   - Statistical entropy and cardinality ratio: $C = \frac{k}{N}$.
3. When the number of distinct values at segment position $i$ reaches a threshold $K$ (e.g., $K \ge 3$ or $K \ge 5$) while adhering to invariant guardrails, the segment is dynamically promoted from static to parameterized:
   ```text
   /api/stores/downtown ──┐
   /api/stores/uptown   ──┼──► Promoted to: /api/stores/:storeId
   /api/stores/suburbs  ──┘
   ```

---

## 3. Data Structures & Algorithm Design

### A. The Path Trie Node
```typescript
interface PathTrieNode {
  readonly segmentName: string;
  isDynamic: boolean;
  dynamicToken?: string;
  totalHits: number;
  distinctValues: Set<string>;
  children: Map<string, PathTrieNode>;
}
```

### B. Convergence & Re-aggregation Rules
1. **Static Invariant Guardrails**:
   - Reserved static words (`api`, `login`, `status`, `health`, `me`, `self`, `new`, `create`, `admin`) and version patterns (`v1`, `v2`, `v1beta1`) can **never** be promoted, regardless of observation count.
2. **Cardinality Threshold**:
   - Promotion requires $k \ge 3$ distinct values under the same parent node, or $k \ge 2$ with matching HTTP method distributions and response schema shapes.
3. **Aggregate Consolidation**:
   - When a segment position is promoted, existing static aggregates under that position (e.g., `GET /api/stores/downtown` and `GET /api/stores/uptown`) are merged into the unified parameterized aggregate `GET /api/stores/:storeId`.
   - All historical transaction references, status codes, and query parameter schemas are preserved and consolidated.

---

## 4. Implementation Roadmap

- **Milestone 1 (Complete)**: Single-observation conservative heuristics & static guardrails ([`@luxray/normalization`](file:///d:/programming/NEXT/Luxray/packages/normalization)).
- **Milestone 2 (Complete)**: Core schema inference & type merging ([`@luxray/schema-inference`](file:///d:/programming/NEXT/Luxray/packages/schema-inference)).
- **Future Milestone**: Path Trie clustering engine with retro-active aggregate convergence and confidence scoring.

