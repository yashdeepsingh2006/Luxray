import type { InferredPrimitiveSchema } from '@luxray/shared';

export interface PrimitiveInferenceResult {
  readonly isPrimitive: boolean;
  readonly type: InferredPrimitiveSchema['type'];
}

/**
 * Classifies JavaScript scalar values into strict primitive schema types.
 */
export class PrimitiveInferencer {
  public static infer(value: unknown): PrimitiveInferenceResult {
    if (value === null) {
      return { isPrimitive: true, type: 'null' };
    }

    if (typeof value === 'boolean') {
      return { isPrimitive: true, type: 'boolean' };
    }

    if (typeof value === 'string') {
      return { isPrimitive: true, type: 'string' };
    }

    if (typeof value === 'number') {
      // Distinguish integer from floating-point
      return {
        isPrimitive: true,
        type: Number.isInteger(value) ? 'integer' : 'number',
      };
    }

    return { isPrimitive: false, type: 'any' };
  }
}

