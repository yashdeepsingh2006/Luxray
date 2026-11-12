import type {
  FieldMetadata,
  InferredArraySchema,
  InferredObjectSchema,
  InferredPrimitiveSchema,
  InferredSchema,
  InferredUnionSchema,
} from '@luxray/shared';
import type { SampleRedactor } from '../redactor/sample-redactor.js';

export interface MergerOptions {
  maxRetainedSampleValues?: number;
  redactor?: SampleRedactor;
}

/**
 * Deterministic schema merger combining multiple schema observations.
 * Handles optional fields, nullability, type promotions (integer -> number),
 * empty-array refinement, and union variants without data pollution.
 */
export class SchemaMerger {
  private readonly maxSamples: number;
  private readonly redactor?: SampleRedactor;

  constructor(options?: MergerOptions) {
    this.maxSamples = options?.maxRetainedSampleValues ?? 5;
    this.redactor = options?.redactor;
  }

  /**
   * Merges two InferredSchema trees into a single reconciled InferredSchema.
   */
  public merge(a: InferredSchema, b: InferredSchema): InferredSchema {
    // 0. If either schema is unconstrained 'any', refine to the concrete schema
    if (a.type === 'any' && b.type !== 'any') {
      return {
        ...b,
        isNullable: a.isNullable || b.isNullable,
        isOptional: a.isOptional || b.isOptional,
      };
    }
    if (b.type === 'any' && a.type !== 'any') {
      return {
        ...a,
        isNullable: a.isNullable || b.isNullable,
        isOptional: a.isOptional || b.isOptional,
      };
    }
    if (a.type === 'any' && b.type === 'any') {
      return {
        type: 'any',
        isNullable: a.isNullable || b.isNullable,
        isOptional: a.isOptional || b.isOptional,
      };
    }

    // 1. If schemas are identical primitives
    if (a.type === b.type && this.isPrimitiveType(a.type)) {
      return this.mergePrimitives(
        a as InferredPrimitiveSchema,
        b as InferredPrimitiveSchema
      );
    }

    // 2. Integer and Number promotion: (integer + number -> number)
    if (
      (a.type === 'integer' && b.type === 'number') ||
      (a.type === 'number' && b.type === 'integer')
    ) {
      const samples = this.mergeSamples(
        (a as InferredPrimitiveSchema).sampleValues,
        (b as InferredPrimitiveSchema).sampleValues
      );
      return {
        type: 'number',
        isNullable: a.isNullable || b.isNullable,
        isOptional: a.isOptional || b.isOptional,
        sampleValues: samples,
      };
    }

    // 3. Null handling with non-null types: sets isNullable = true
    if (a.type === 'null' && b.type !== 'null') {
      return { ...b, isNullable: true };
    }
    if (b.type === 'null' && a.type !== 'null') {
      return { ...a, isNullable: true };
    }

    // 4. Object + Object merge
    if (a.type === 'object' && b.type === 'object') {
      return this.mergeObjects(a as InferredObjectSchema, b as InferredObjectSchema);
    }

    // 5. Array + Array merge
    if (a.type === 'array' && b.type === 'array') {
      return this.mergeArrays(a as InferredArraySchema, b as InferredArraySchema);
    }

    // 6. Union handling
    if (a.type === 'union' || b.type === 'union') {
      return this.mergeUnion(a, b);
    }

    // 7. Conflicting incompatible types: form a new union
    return {
      type: 'union',
      variants: [a, b],
      isNullable: a.isNullable || b.isNullable,
      isOptional: a.isOptional || b.isOptional,
    };
  }

  private mergePrimitives(
    a: InferredPrimitiveSchema,
    b: InferredPrimitiveSchema
  ): InferredPrimitiveSchema {
    const samples = this.mergeSamples(a.sampleValues, b.sampleValues);
    return {
      type: a.type,
      isNullable: a.isNullable || b.isNullable,
      isOptional: a.isOptional || b.isOptional,
      sampleValues: samples,
    };
  }

  private mergeObjects(
    a: InferredObjectSchema,
    b: InferredObjectSchema
  ): InferredObjectSchema {
    const mergedFields: Record<string, FieldMetadata> = {};
    const allFieldNames = new Set([...Object.keys(a.fields), ...Object.keys(b.fields)]);

    for (const name of allFieldNames) {
      const fieldA = a.fields[name];
      const fieldB = b.fields[name];

      if (fieldA && fieldB) {
        // Field observed in BOTH objects
        const mergedChildSchema = this.merge(fieldA.schema, fieldB.schema);
        const occurrences = fieldA.occurrences + fieldB.occurrences;
        const totalParent =
          fieldA.totalParentObservations + fieldB.totalParentObservations;
        const isOptional = occurrences < totalParent;
        const isNullable = fieldA.isNullable || fieldB.isNullable;
        const sampleValues = this.mergeSamples(
          fieldA.sampleValues,
          fieldB.sampleValues,
          name
        );

        const presenceRatio = occurrences / totalParent;
        const volumeFactor = Math.min(1.0, occurrences / 10);
        const parsingValidityRatio = 1.0;
        const structuralStabilityRatio = Math.round(presenceRatio * 100) / 100;
        const confidenceScore = Math.round(
          (0.4 * volumeFactor + 0.3 * parsingValidityRatio + 0.3 * structuralStabilityRatio) * 100
        ) / 100;
        const confidenceLevel =
          confidenceScore >= 0.8 && occurrences >= 10 && presenceRatio >= 0.7
            ? 'high'
            : confidenceScore >= 0.45 && occurrences >= 3
              ? 'medium'
              : 'low';

        mergedFields[name] = {
          name,
          schema: mergedChildSchema,
          isOptional,
          isNullable,
          occurrences,
          totalParentObservations: totalParent,
          sampleValues,
          confidence: {
            score: confidenceScore,
            level: confidenceLevel,
            volumeFactor,
            parsingValidityRatio,
            structuralStabilityRatio,
            rationale: [
              `Field observed in ${occurrences} of ${totalParent} parent object(s) (${Math.round(presenceRatio * 100)}% presence).`,
            ],
          },
        };
      } else if (fieldA) {
        // Field observed ONLY in object A -> missing in B -> marked optional
        const totalParent =
          fieldA.totalParentObservations +
          this.getParentObservationsFromSibling(b.fields);

        const occurrences = fieldA.occurrences;
        const presenceRatio = occurrences / totalParent;
        const volumeFactor = Math.min(1.0, occurrences / 10);
        const parsingValidityRatio = 1.0;
        const structuralStabilityRatio = Math.round(presenceRatio * 100) / 100;
        const confidenceScore = Math.round(
          (0.4 * volumeFactor + 0.3 * parsingValidityRatio + 0.3 * structuralStabilityRatio) * 100
        ) / 100;
        const confidenceLevel =
          confidenceScore >= 0.8 && occurrences >= 10 && presenceRatio >= 0.7
            ? 'high'
            : confidenceScore >= 0.45 && occurrences >= 3
              ? 'medium'
              : 'low';

        mergedFields[name] = {
          ...fieldA,
          isOptional: true,
          totalParentObservations: totalParent,
          confidence: {
            score: confidenceScore,
            level: confidenceLevel,
            volumeFactor,
            parsingValidityRatio,
            structuralStabilityRatio,
            rationale: [
              `Field missing in sibling observation; observed in ${occurrences} of ${totalParent} parent object(s) (${Math.round(presenceRatio * 100)}% presence).`,
            ],
          },
        };
      } else if (fieldB) {
        // Field observed ONLY in object B -> missing in A -> marked optional
        const totalParent =
          fieldB.totalParentObservations +
          this.getParentObservationsFromSibling(a.fields);

        const occurrences = fieldB.occurrences;
        const presenceRatio = occurrences / totalParent;
        const volumeFactor = Math.min(1.0, occurrences / 10);
        const parsingValidityRatio = 1.0;
        const structuralStabilityRatio = Math.round(presenceRatio * 100) / 100;
        const confidenceScore = Math.round(
          (0.4 * volumeFactor + 0.3 * parsingValidityRatio + 0.3 * structuralStabilityRatio) * 100
        ) / 100;
        const confidenceLevel =
          confidenceScore >= 0.8 && occurrences >= 10 && presenceRatio >= 0.7
            ? 'high'
            : confidenceScore >= 0.45 && occurrences >= 3
              ? 'medium'
              : 'low';

        mergedFields[name] = {
          ...fieldB,
          isOptional: true,
          totalParentObservations: totalParent,
          confidence: {
            score: confidenceScore,
            level: confidenceLevel,
            volumeFactor,
            parsingValidityRatio,
            structuralStabilityRatio,
            rationale: [
              `Field missing in prior observation; observed in ${occurrences} of ${totalParent} parent object(s) (${Math.round(presenceRatio * 100)}% presence).`,
            ],
          },
        };
      }
    }

    return {
      type: 'object',
      fields: mergedFields,
      isNullable: a.isNullable || b.isNullable,
      isOptional: a.isOptional || b.isOptional,
    };
  }

  private mergeArrays(
    a: InferredArraySchema,
    b: InferredArraySchema
  ): InferredArraySchema {
    let itemSchema: InferredSchema;
    if (a.itemSchema.type === 'any') {
      itemSchema = b.itemSchema;
    } else if (b.itemSchema.type === 'any') {
      itemSchema = a.itemSchema;
    } else {
      itemSchema = this.merge(a.itemSchema, b.itemSchema);
    }

    return {
      type: 'array',
      itemSchema,
      isNullable: a.isNullable || b.isNullable,
      isOptional: a.isOptional || b.isOptional,
    };
  }

  private mergeUnion(a: InferredSchema, b: InferredSchema): InferredUnionSchema {
    let existingVariants: InferredSchema[] =
      a.type === 'union' ? [...(a as InferredUnionSchema).variants] : [a];

    const toMergeVariants: InferredSchema[] =
      b.type === 'union' ? [...(b as InferredUnionSchema).variants] : [b];

    for (const toMerge of toMergeVariants) {
      // If toMerge is uninformative 'any' and we already have concrete variants, do not add 'any'
      if (toMerge.type === 'any' && existingVariants.some((v) => v.type !== 'any')) {
        continue;
      }

      // If existingVariants has only 'any' and toMerge is concrete, replace 'any'
      if (
        existingVariants.length === 1 &&
        existingVariants[0]?.type === 'any' &&
        toMerge.type !== 'any'
      ) {
        existingVariants = [toMerge];
        continue;
      }

      let mergedIntoExisting = false;
      for (let i = 0; i < existingVariants.length; i++) {
        const variant = existingVariants[i]!;
        if (
          variant.type === toMerge.type ||
          (variant.type === 'integer' && toMerge.type === 'number') ||
          (variant.type === 'number' && toMerge.type === 'integer')
        ) {
          existingVariants[i] = this.merge(variant, toMerge);
          mergedIntoExisting = true;
          break;
        }
      }
      if (!mergedIntoExisting) {
        existingVariants.push(toMerge);
      }
    }

    return {
      type: 'union',
      variants: existingVariants,
      isNullable: a.isNullable || b.isNullable,
      isOptional: a.isOptional || b.isOptional,
    };
  }

  private mergeSamples(
    a?: readonly unknown[],
    b?: readonly unknown[],
    fieldName?: string
  ): readonly unknown[] {
    const seen = new Set<unknown>();
    const result: unknown[] = [];

    const addSamples = (arr?: readonly unknown[]) => {
      if (!arr) return;
      for (const item of arr) {
        if (result.length >= this.maxSamples) return;
        const sanitized = this.redactor
          ? this.redactor.sanitizeSampleValue(fieldName, item)
          : item;
        const serialized =
          typeof sanitized === 'object' ? JSON.stringify(sanitized) : sanitized;
        if (!seen.has(serialized)) {
          seen.add(serialized);
          result.push(sanitized);
        }
      }
    };

    addSamples(a);
    addSamples(b);

    return result;
  }

  private getParentObservationsFromSibling(fields: Record<string, FieldMetadata>): number {
    const values = Object.values(fields);
    if (values.length === 0) return 1;
    let maxParent = 1;
    for (const f of values) {
      if (f.totalParentObservations > maxParent) {
        maxParent = f.totalParentObservations;
      }
    }
    return maxParent;
  }

  private isPrimitiveType(type: string): boolean {
    return (
      type === 'string' ||
      type === 'number' ||
      type === 'integer' ||
      type === 'boolean' ||
      type === 'null' ||
      type === 'any'
    );
  }
}
