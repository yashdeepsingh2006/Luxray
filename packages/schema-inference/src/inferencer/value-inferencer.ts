import type {
  FieldMetadata,
  InferredArraySchema,
  InferredObjectSchema,
  InferredPrimitiveSchema,
  InferredSchema,
} from '@luxray/shared';
import { PrimitiveInferencer } from './primitive-inferencer.js';
import { SchemaMerger } from '../merger/schema-merger.js';
import { SampleRedactor, type RedactionOptions } from '../redactor/sample-redactor.js';

export interface ValueInferencerOptions {
  maxNestingDepth?: number;
  maxArraySamples?: number;
  maxRetainedSampleValues?: number;
  redaction?: RedactionOptions;
  redactor?: SampleRedactor;
}

/**
 * Infers an InferredSchema Intermediate Representation (IR) from any valid JavaScript value.
 * Protects against deep recursion, unbounded arrays, circular structures, and credential leakage.
 */
export class ValueInferencer {
  private readonly maxDepth: number;
  private readonly maxArraySamples: number;
  private readonly maxSamples: number;
  private readonly merger: SchemaMerger;
  private readonly redactor: SampleRedactor;

  constructor(options?: ValueInferencerOptions) {
    this.maxDepth = options?.maxNestingDepth ?? 20;
    this.maxArraySamples = options?.maxArraySamples ?? 50;
    this.maxSamples = options?.maxRetainedSampleValues ?? 5;
    this.redactor = options?.redactor ?? new SampleRedactor(options?.redaction);
    this.merger = new SchemaMerger({
      maxRetainedSampleValues: this.maxSamples,
      redactor: this.redactor,
    });
  }

  /**
   * Recursively infers the schema of any JavaScript value.
   */
  public infer(value: unknown, depth = 0, fieldName?: string): InferredSchema {
    // 1. Guard against unbounded recursion
    if (depth >= this.maxDepth) {
      return { type: 'any' };
    }

    // 2. Primitive inference
    const prim = PrimitiveInferencer.infer(value);
    if (prim.isPrimitive) {
      if (prim.type === 'null') {
        return { type: 'null', isNullable: true, sampleValues: [null] };
      }

      const sanitizedSample = this.redactor.sanitizeSampleValue(fieldName, value);
      return {
        type: prim.type,
        sampleValues: [sanitizedSample],
      } as InferredPrimitiveSchema;
    }

    // 3. Array inference
    if (Array.isArray(value)) {
      return this.inferArray(value, depth, fieldName);
    }

    // 4. Object inference
    if (typeof value === 'object' && value !== null) {
      return this.inferObject(value as Record<string, unknown>, depth);
    }

    return { type: 'any' };
  }

  private inferArray(arr: unknown[], depth: number, fieldName?: string): InferredArraySchema {
    if (arr.length === 0) {
      return {
        type: 'array',
        itemSchema: { type: 'any' },
      };
    }

    // Bound array sample size to avoid O(N) traversal on huge lists
    const sampleLimit = Math.min(arr.length, this.maxArraySamples);
    let unifiedItemSchema: InferredSchema = this.infer(arr[0], depth + 1, fieldName);

    for (let i = 1; i < sampleLimit; i++) {
      const currentItemSchema = this.infer(arr[i], depth + 1, fieldName);
      unifiedItemSchema = this.merger.merge(unifiedItemSchema, currentItemSchema);
    }

    return {
      type: 'array',
      itemSchema: unifiedItemSchema,
    };
  }

  private inferObject(
    obj: Record<string, unknown>,
    depth: number
  ): InferredObjectSchema {
    const fields: Record<string, FieldMetadata> = {};

    for (const [key, val] of Object.entries(obj)) {
      const childSchema = this.infer(val, depth + 1, key);
      const isNull = val === null;

      fields[key] = {
        name: key,
        schema: childSchema,
        isOptional: false,
        isNullable: isNull || Boolean(childSchema.isNullable),
        occurrences: 1,
        totalParentObservations: 1,
        sampleValues: this.extractSampleValue(val, key),
        confidence: {
          score: 0.7,
          level: 'medium',
          volumeFactor: 0.1,
          parsingValidityRatio: 1.0,
          structuralStabilityRatio: 1.0,
          rationale: ['Field observed in 1 of 1 parent object(s) (100% presence).'],
        },
      };
    }

    return {
      type: 'object',
      fields,
    };
  }

  private extractSampleValue(val: unknown, fieldName?: string): readonly unknown[] {
    if (val === null || val === undefined) return [null];

    const sanitized = this.redactor.sanitizeSampleValue(fieldName, val);
    if (sanitized !== val) {
      return [sanitized];
    }

    if (typeof val === 'object') {
      const snippet = JSON.stringify(val);
      return [snippet.length > 80 ? snippet.slice(0, 80) + '...' : snippet];
    }
    return [val];
  }
}
