import type {
  InferredArraySchema,
  InferredObjectSchema,
  InferredSchema,
  InferredUnionSchema,
  SchemaConfidence,
} from '@luxray/shared';

export interface ConfidenceInput {
  readonly totalObservations: number;
  readonly validJsonObservations: number;
  readonly emptyBodyObservations: number;
  readonly nonJsonObservations: number;
  readonly truncatedObservations?: number;
  readonly schema?: InferredSchema;
  readonly hasInferredItemSchema?: boolean;
}

/**
 * Calculates deterministic evidentiary confidence ratings separating parsing validity from structural stability.
 *
 * Mathematical Model:
 * 1. Volume Factor (S in [0, 1]):
 *    S = min(1.0, N_valid / 10). Reaches saturation at 10 or more valid observations.
 * 2. Parsing Validity Ratio (V in [0, 1]):
 *    V = N_valid / N_total. Measures the proportion of successfully parsed JSON observations vs noise/truncation.
 * 3. Structural Stability Ratio (H in [0.1, 1.0]):
 *    Measures contract convergence and absence of conflicting polymorphic variants.
 *    - Single type / uniform object: H = 1.0 (or 0.5 + 0.5 * requiredFieldRatio)
 *    - Union with K variants: H = max(0.2, 1.0 - (K - 1) * 0.25)
 *    - Unconstrained any: H = 0.1
 * 4. Composite Score:
 *    Score = round(0.40 * S + 0.30 * V + 0.30 * H, 2)
 *
 * Tier Boundaries:
 * - 'high': Score >= 0.80 AND N_valid >= 10 AND V >= 0.85 AND H >= 0.70.
 *           (Heterogeneous schemas with H < 0.70 are strictly capped at 'medium' or 'low').
 * - 'medium': Score >= 0.45 AND N_valid >= 3.
 * - 'low': Score < 0.45 OR N_valid < 3.
 */
export class ConfidenceEvaluator {
  public static evaluate(input: ConfidenceInput): SchemaConfidence {
    const {
      totalObservations,
      validJsonObservations,
      emptyBodyObservations,
      nonJsonObservations,
      truncatedObservations = 0,
      schema,
    } = input;

    if (totalObservations === 0) {
      return {
        score: 0.0,
        level: 'low',
        volumeFactor: 0.0,
        parsingValidityRatio: 0.0,
        structuralStabilityRatio: 0.0,
        rationale: ['No observations recorded yet.'],
      };
    }

    const rationale: string[] = [];

    // Special clean empty responses (e.g. HTTP 204 No Content)
    if (validJsonObservations === 0 && emptyBodyObservations > 0) {
      const emptyRatio = emptyBodyObservations / totalObservations;
      const sEmpty = Math.min(1.0, emptyBodyObservations / 5);
      const score = Math.round(sEmpty * emptyRatio * 100) / 100;
      const level =
        score >= 0.75 && emptyBodyObservations >= 5 && emptyRatio >= 0.85
          ? 'high'
          : score >= 0.35 && emptyBodyObservations >= 2
            ? 'medium'
            : 'low';

      rationale.push(
        `Consistently empty body: ${emptyBodyObservations} empty observation(s) across ${totalObservations} transaction(s).`
      );
      if (emptyRatio === 1.0) {
        rationale.push('Payload is 100% consistently empty.');
      }
      return {
        score,
        level,
        volumeFactor: Math.round(sEmpty * 100) / 100,
        parsingValidityRatio: Math.round(emptyRatio * 100) / 100,
        structuralStabilityRatio: 1.0,
        rationale,
      };
    }

    const volumeFactor = Math.min(1.0, validJsonObservations / 10);
    const parsingValidityRatio = validJsonObservations / totalObservations;
    const structuralStabilityRatio = this.calculateStructuralStability(schema);

    // Multiplicative evidentiary model: volumeFactor gates structural & parsing validity
    const score =
      Math.round(
        volumeFactor *
          (0.50 * parsingValidityRatio + 0.50 * structuralStabilityRatio) *
          100
      ) / 100;

    rationale.push(
      `Observation volume: ${validJsonObservations} valid payload(s) across ${totalObservations} transaction(s) (volume factor: ${volumeFactor.toFixed(2)}).`
    );

    if (validJsonObservations >= 10) {
      rationale.push('Sufficient sample size (>= 10) observed.');
    } else if (validJsonObservations < 3) {
      rationale.push('Low sample size (< 3); schema optionality and variants may be incomplete.');
    }

    if (nonJsonObservations > 0 || truncatedObservations > 0) {
      const noise = nonJsonObservations + truncatedObservations;
      const noisePercent = Math.round((noise / totalObservations) * 100);
      rationale.push(
        `${noise} unparseable, truncated, or non-JSON observation(s) recorded (${noisePercent}% noise ratio).`
      );
    }

    if (structuralStabilityRatio >= 0.85) {
      rationale.push('High structural stability: schema demonstrates consistent field and type structures.');
    } else if (structuralStabilityRatio < 0.6) {
      rationale.push(
        `Low structural stability (${structuralStabilityRatio.toFixed(2)}): schema contains polymorphic variants or high field variance.`
      );
    }

    // Determine Tier with strict evidentiary constraints
    let level: 'low' | 'medium' | 'high';
    if (
      score >= 0.75 &&
      validJsonObservations >= 10 &&
      parsingValidityRatio >= 0.85 &&
      structuralStabilityRatio >= 0.7
    ) {
      level = 'high';
    } else if (score >= 0.35 && validJsonObservations >= 3) {
      level = 'medium';
    } else {
      level = 'low';
    }

    return {
      score,
      level,
      volumeFactor: Math.round(volumeFactor * 100) / 100,
      parsingValidityRatio: Math.round(parsingValidityRatio * 100) / 100,
      structuralStabilityRatio: Math.round(structuralStabilityRatio * 100) / 100,
      rationale,
    };
  }

  private static calculateStructuralStability(schema?: InferredSchema): number {
    if (!schema) return 0.5;

    switch (schema.type) {
      case 'any':
        return 0.1;

      case 'union': {
        const variants = (schema as InferredUnionSchema).variants;
        const count = variants.length;
        if (count <= 1) return 1.0;
        // Each additional conflicting variant penalizes stability by 0.25
        return Math.max(0.2, 1.0 - (count - 1) * 0.25);
      }

      case 'object': {
        const fields = Object.values((schema as InferredObjectSchema).fields);
        if (fields.length === 0) return 0.8;
        const requiredCount = fields.filter((f) => !f.isOptional).length;
        const requiredRatio = requiredCount / fields.length;
        return Math.round((0.5 + 0.5 * requiredRatio) * 100) / 100;
      }

      case 'array': {
        const itemSchema = (schema as InferredArraySchema).itemSchema;
        if (itemSchema.type === 'any') return 0.5;
        if (itemSchema.type === 'union') {
          return this.calculateStructuralStability(itemSchema);
        }
        return 1.0;
      }

      case 'string':
      case 'number':
      case 'integer':
      case 'boolean':
      case 'null':
        return 1.0;

      default:
        return 0.5;
    }
  }
}
