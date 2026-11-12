import { singularize } from './singularize.js';
import type { DynamicSegmentKind } from '../heuristics/segment-classifier.js';

export interface DynamicSegmentContext {
  readonly index: number;
  readonly value: string;
  readonly kind: DynamicSegmentKind;
  readonly previousSegment?: string;
}

/**
 * Deterministically infers parameter names from contextual path hierarchy.
 */
export class ParameterNamer {
  /**
   * Generates parameter names for all dynamic segments in a path.
   */
  public static nameParameters(
    segments: readonly string[],
    dynamicIndices: ReadonlyMap<number, DynamicSegmentKind>
  ): Map<number, string> {
    const result = new Map<number, string>();
    const totalDynamic = dynamicIndices.size;
    const usedNames = new Set<string>();

    for (const [index, kind] of dynamicIndices.entries()) {
      const prevSegment = index > 0 ? segments[index - 1] : undefined;
      let paramName: string;

      if (kind === 'slug') {
        paramName = totalDynamic === 1 ? 'slug' : prevSegment ? `${singularize(prevSegment)}Slug` : 'slug';
      } else if (totalDynamic === 1) {
        // Single dynamic parameter: use standard ":id" fallback as in "/api/users/:id"
        paramName = 'id';
      } else {
        // Nested / multiple dynamic parameters: use context to disambiguate,
        // e.g. "/products/:productId/reviews/:reviewId"
        if (prevSegment && prevSegment.length > 1) {
          const singular = singularize(prevSegment);
          paramName = `${singular}Id`;
        } else {
          paramName = 'id';
        }
      }

      // Avoid collision if multiple parameters derive the same name
      let uniqueName = paramName;
      let counter = 2;
      while (usedNames.has(uniqueName)) {
        uniqueName = `${paramName}_${counter}`;
        counter++;
      }

      usedNames.add(uniqueName);
      result.set(index, `:${uniqueName}`);
    }

    return result;
  }
}

