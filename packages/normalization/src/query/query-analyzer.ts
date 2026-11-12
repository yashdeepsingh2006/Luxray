import type { QueryParamInferredType, QueryParamMetadata } from '@luxray/shared';

/**
 * Analyzes and classifies query parameters observed across HTTP requests.
 */
export class QueryAnalyzer {
  /**
   * Infers primitive scalar data type from a query parameter string value.
   */
  public static inferType(value: string): QueryParamInferredType {
    const trimmed = value.trim();

    if (trimmed === '' || trimmed.toLowerCase() === 'null') {
      return 'null';
    }

    if (trimmed === 'true' || trimmed === 'false') {
      return 'boolean';
    }

    // Number check: pure integer or float
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
      return 'number';
    }

    return 'string';
  }

  /**
   * Merges a newly observed parameter values array into an existing or new QueryParamMetadata record.
   */
  public static merge(
    paramName: string,
    existing: QueryParamMetadata | undefined,
    observedValues: readonly string[],
    totalEndpointObservations: number
  ): QueryParamMetadata {
    const isArrayObservation = observedValues.length > 1;
    const observedTypes = new Set<QueryParamInferredType>(existing?.types ?? []);

    for (const val of observedValues) {
      observedTypes.add(this.inferType(val));
    }

    if (isArrayObservation) {
      observedTypes.add('array');
    }

    const occurrences = (existing?.occurrences ?? 0) + 1;
    const required = occurrences === totalEndpointObservations;

    // Collect bounded set of unique sample values (max 5)
    const samples = new Set<string>(existing?.sampleValues ?? []);
    for (const val of observedValues) {
      if (samples.size < 5) {
        samples.add(val);
      }
    }

    return {
      name: paramName,
      types: Array.from(observedTypes),
      isArray: existing?.isArray || isArrayObservation,
      required,
      occurrences,
      sampleValues: Array.from(samples),
    };
  }
}

