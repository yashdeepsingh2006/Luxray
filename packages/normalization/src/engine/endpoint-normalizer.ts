import type { EndpointIdentity, NormalizedEndpoint } from '@luxray/shared';
import { UrlParser } from '../url/url-parser.js';
import { SegmentClassifier, type DynamicSegmentKind } from '../heuristics/segment-classifier.js';
import { ParameterNamer } from '../naming/parameter-namer.js';

export interface NormalizerOptions {
  /**
   * If true, always formats parameter names contextually (e.g. ":userId")
   * instead of ":id" when only one dynamic parameter is present.
   * Default: false
   */
  alwaysUseContextualNames?: boolean;
}

/**
 * Deterministic API Endpoint Normalizer.
 * Analyzes raw HTTP request URLs and converts them into standardized API endpoint identities.
 */
export class EndpointNormalizer {
  private readonly options: NormalizerOptions;

  constructor(options?: NormalizerOptions) {
    this.options = {
      alwaysUseContextualNames: options?.alwaysUseContextualNames ?? false,
    };
  }

  /**
   * Normalizes a raw URL and HTTP method into a NormalizedEndpoint entity.
   */
  public normalize(url: string, method = 'GET'): NormalizedEndpoint {
    const parsed = UrlParser.parse(url);
    const upperMethod = method.toUpperCase().trim();
    const segments = parsed.segments;

    const dynamicIndices = new Map<number, DynamicSegmentKind>();

    // Step 1: Classify each segment
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i]!;
      const prevSegment = i > 0 ? segments[i - 1] : undefined;
      const classification = SegmentClassifier.classify(segment, prevSegment);

      if (classification.isDynamic && classification.kind) {
        dynamicIndices.set(i, classification.kind);
      }
    }

    // Step 2: Infer parameter names
    const parameterTokens = ParameterNamer.nameParameters(segments, dynamicIndices);

    // Step 3: Reconstruct normalized path and extract path parameters
    const pathParameters: Record<string, string> = {};
    const normalizedSegments: string[] = [];

    for (let i = 0; i < segments.length; i++) {
      const rawSegment = segments[i]!;
      const token = parameterTokens.get(i);

      if (token) {
        normalizedSegments.push(token);
        const paramKey = token.slice(1); // remove leading colon
        pathParameters[paramKey] = rawSegment;
      } else {
        normalizedSegments.push(rawSegment);
      }
    }

    const normalizedPath =
      normalizedSegments.length === 0 ? '/' : `/${normalizedSegments.join('/')}`;

    // Step 4: Construct canonical endpoint identity
    const originPart = parsed.origin ? parsed.origin : '';
    const identityId = `${upperMethod} ${originPart}${normalizedPath}`;

    const identity: EndpointIdentity = {
      id: identityId,
      method: upperMethod,
      origin: parsed.origin,
      pathname: normalizedPath,
    };

    // Step 5: Convert searchParams Map to plain object
    const queryParameters: Record<string, string[]> = {};
    for (const [key, values] of parsed.searchParams.entries()) {
      queryParameters[key] = [...values];
    }

    return {
      identity,
      rawUrl: parsed.rawUrl,
      rawPath: parsed.rawPath,
      normalizedPath,
      pathParameters,
      queryParameters,
    };
  }
}

