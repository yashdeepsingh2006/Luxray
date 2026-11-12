import type {
  CapturedTransaction,
  EndpointSchemaAggregate,
  InferredRequestDefinition,
  InferredResponseDefinition,
  InferredSchema,
} from '@luxray/shared';
import type { EndpointNormalizer } from '@luxray/normalization';
import { ContentDetector } from '../parser/content-detector.js';
import { MediaTypeNormalizer } from '../parser/media-type-normalizer.js';
import { ValueInferencer } from '../inferencer/value-inferencer.js';
import { SchemaMerger } from '../merger/schema-merger.js';
import { SampleRedactor, type RedactionOptions } from '../redactor/sample-redactor.js';
import { ConfidenceEvaluator } from '../provenance/confidence-evaluator.js';

export interface SchemaInferenceEngineOptions {
  normalizer?: EndpointNormalizer;
  maxPayloadSizeBytes?: number;
  maxNestingDepth?: number;
  maxArraySamples?: number;
  maxRetainedSampleValues?: number;
  maxRetainedTransactions?: number;
  redaction?: RedactionOptions;
  redactor?: SampleRedactor;
}

export function normalizeMediaType(contentType?: string | null): string {
  return MediaTypeNormalizer.normalize(contentType);
}

function getHeader(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return v;
    }
  }
  return undefined;
}

/**
 * Hardened engine that ingests captured HTTP transactions, infers request and response schemas,
 * groups responses by status code and normalized media type, redacts credentials, handles body truncation,
 * and derives evidentiary confidence ratings.
 */
export class SchemaInferenceEngine {
  private readonly normalizer?: EndpointNormalizer;
  private readonly maxPayloadSizeBytes: number;
  private readonly maxRetainedSamples: number;
  private readonly maxRetainedTransactions: number;
  private readonly redactor: SampleRedactor;
  private readonly inferencer: ValueInferencer;
  private readonly merger: SchemaMerger;
  private readonly aggregates = new Map<string, EndpointSchemaAggregate>();

  constructor(options?: SchemaInferenceEngineOptions) {
    this.normalizer = options?.normalizer;
    this.maxPayloadSizeBytes = options?.maxPayloadSizeBytes ?? 5 * 1024 * 1024;
    this.maxRetainedSamples = options?.maxRetainedSampleValues ?? 5;
    this.maxRetainedTransactions = options?.maxRetainedTransactions ?? 100;
    this.redactor = options?.redactor ?? new SampleRedactor(options?.redaction);
    this.inferencer = new ValueInferencer({
      maxNestingDepth: options?.maxNestingDepth,
      maxArraySamples: options?.maxArraySamples,
      maxRetainedSampleValues: options?.maxRetainedSampleValues,
      redactor: this.redactor,
    });
    this.merger = new SchemaMerger({
      maxRetainedSampleValues: options?.maxRetainedSampleValues,
      redactor: this.redactor,
    });
  }

  /**
   * Infers schema IR from any in-memory JavaScript data value.
   */
  public inferFromValue(value: unknown, fieldName?: string): InferredSchema {
    return this.inferencer.infer(value, 0, fieldName);
  }

  /**
   * Parses and infers schema IR from raw JSON string content.
   */
  public inferFromJson(rawJson: string, contentType?: string): InferredSchema | null {
    const parseResult = ContentDetector.parseJson(
      rawJson,
      contentType,
      this.maxPayloadSizeBytes
    );
    if (!parseResult.isValidJson) {
      return null;
    }
    return this.inferencer.infer(parseResult.data);
  }

  /**
   * Reconciles two schemas into a unified, backward-compatible schema.
   */
  public mergeSchemas(a: InferredSchema, b: InferredSchema): InferredSchema {
    return this.merger.merge(a, b);
  }

  /**
   * Ingests a CapturedTransaction and updates request/response schemas for the corresponding endpoint.
   */
  public ingestTransaction(
    transaction: CapturedTransaction,
    explicitEndpointId?: string
  ): EndpointSchemaAggregate {
    const endpointId = this.resolveEndpointId(transaction, explicitEndpointId);
    const txTime = transaction.timing?.startTime ?? Date.now();

    let aggregate = this.aggregates.get(endpointId);
    if (!aggregate) {
      aggregate = {
        endpointId,
        requests: {},
        responses: {},
        lastUpdatedAt: txTime,
      };
    }

    // 1. Process Request Payload
    const updatedRequests = { ...(aggregate.requests ?? {}) };
    const rawReqBody = transaction.request.postData;
    const rawReqContentType =
      getHeader(transaction.request.headers, 'content-type') ?? 'application/json';
    const reqMediaType = MediaTypeNormalizer.normalize(rawReqContentType);

    const existingReq = updatedRequests[reqMediaType] ?? aggregate.request;
    const updatedReq = this.processRequest(
      transaction,
      existingReq,
      rawReqContentType,
      reqMediaType,
      txTime
    );

    if (updatedReq) {
      updatedRequests[reqMediaType] = updatedReq;
    }

    // Primary request: prefer application/json if present, otherwise updatedReq
    const primaryRequest =
      updatedRequests['application/json'] ??
      updatedReq ??
      aggregate.request;

    // 2. Process Response Payload
    // Deep clone response structure: Record<number, Record<string, InferredResponseDefinition>>
    const updatedResponses: Record<number, Record<string, InferredResponseDefinition>> = {};
    for (const [codeStr, mediaMap] of Object.entries(aggregate.responses)) {
      updatedResponses[Number(codeStr)] = { ...mediaMap };
    }

    if (transaction.response) {
      const statusCode = transaction.response.status;
      const rawRespContentType =
        transaction.response.mimeType ??
        getHeader(transaction.response.headers, 'content-type') ??
        'application/json';
      const respMediaType = MediaTypeNormalizer.normalize(rawRespContentType);

      if (!updatedResponses[statusCode]) {
        updatedResponses[statusCode] = {};
      }

      const existingResponse = updatedResponses[statusCode]![respMediaType];
      const updatedResp = this.processResponse(
        transaction,
        existingResponse,
        rawRespContentType,
        respMediaType,
        txTime
      );

      if (updatedResp) {
        updatedResponses[statusCode]![respMediaType] = updatedResp;
      }
    }

    const updatedAggregate: EndpointSchemaAggregate = {
      endpointId,
      request: primaryRequest,
      requests: updatedRequests,
      responses: updatedResponses,
      lastUpdatedAt: Math.max(aggregate.lastUpdatedAt, txTime),
    };

    this.aggregates.set(endpointId, updatedAggregate);
    return updatedAggregate;
  }

  /**
   * Retrieves an endpoint schema aggregate by ID.
   */
  public getAggregate(endpointId: string): EndpointSchemaAggregate | undefined {
    return this.aggregates.get(endpointId);
  }

  /**
   * Convenience helper to retrieve a response definition by status code and optional media type.
   * If mediaType is omitted, returns 'application/json' if present, or the first available representation.
   */
  public getResponse(
    endpointId: string,
    statusCode: number,
    contentType?: string
  ): InferredResponseDefinition | undefined {
    const agg = this.getAggregate(endpointId);
    if (!agg) return undefined;
    const statusMap = agg.responses[statusCode];
    if (!statusMap) return undefined;

    if (contentType) {
      const norm = MediaTypeNormalizer.normalize(contentType);
      return statusMap[norm];
    }

    return statusMap['application/json'] ?? Object.values(statusMap)[0];
  }

  /**
   * Returns all stored endpoint schema aggregates.
   */
  public getAllAggregates(): readonly EndpointSchemaAggregate[] {
    return Array.from(this.aggregates.values());
  }

  /**
   * Clears all in-memory aggregates.
   */
  public clear(): void {
    this.aggregates.clear();
  }

  private resolveEndpointId(
    transaction: CapturedTransaction,
    explicitEndpointId?: string
  ): string {
    if (explicitEndpointId) {
      return explicitEndpointId;
    }

    if (this.normalizer) {
      return this.normalizer.normalize(
        transaction.request.url,
        transaction.request.method
      ).identity.id;
    }

    try {
      const parsed = new URL(transaction.request.url);
      return `${transaction.request.method.toUpperCase()} ${parsed.pathname}`;
    } catch {
      // Strip query parameters to avoid retaining query credentials
      const pathOnly = transaction.request.url.split('?')[0] ?? transaction.request.url;
      return `${transaction.request.method.toUpperCase()} ${pathOnly}`;
    }
  }

  private processRequest(
    transaction: CapturedTransaction,
    existing: InferredRequestDefinition | undefined,
    contentType: string,
    mediaType: string,
    txTime: number
  ): InferredRequestDefinition | undefined {
    const rawBody = transaction.request.postData;
    const txId = transaction.id;

    if (rawBody === undefined || rawBody === null || rawBody.trim() === '') {
      if (existing) {
        const totalObservations = existing.provenance.totalObservations + 1;
        const emptyBodyObservations = existing.provenance.emptyBodyObservations + 1;
        const transactionIds = this.appendTransactionId(existing.provenance.transactionIds, txId);
        const confidence = ConfidenceEvaluator.evaluate({
          totalObservations,
          validJsonObservations: existing.provenance.validJsonObservations,
          emptyBodyObservations,
          nonJsonObservations: existing.provenance.nonJsonObservations,
          truncatedObservations: existing.provenance.truncatedObservations,
          schema: existing.schema,
        });

        return {
          ...existing,
          provenance: {
            ...existing.provenance,
            totalObservations,
            emptyBodyObservations,
            transactionIds,
            lastObservedAt: Math.max(existing.provenance.lastObservedAt, txTime),
            confidence,
          },
        };
      }
      return undefined;
    }

    const parseResult = ContentDetector.parseJson(
      rawBody,
      contentType,
      this.maxPayloadSizeBytes
    );

    const sanitizedSnippet = this.redactor.sanitizePayloadString(rawBody, 100);

    if (parseResult.isValidJson) {
      const inferred = this.inferencer.infer(parseResult.data);

      if (existing) {
        const mergedSchema = this.merger.merge(existing.schema, inferred);
        const samplePayloads = existing.provenance.samplePayloads.includes(sanitizedSnippet)
          ? existing.provenance.samplePayloads
          : [...existing.provenance.samplePayloads, sanitizedSnippet].slice(-this.maxRetainedSamples);
        const transactionIds = this.appendTransactionId(existing.provenance.transactionIds, txId);

        const totalObservations = existing.provenance.totalObservations + 1;
        const validJsonObservations = existing.provenance.validJsonObservations + 1;
        const confidence = ConfidenceEvaluator.evaluate({
          totalObservations,
          validJsonObservations,
          emptyBodyObservations: existing.provenance.emptyBodyObservations,
          nonJsonObservations: existing.provenance.nonJsonObservations,
          truncatedObservations: existing.provenance.truncatedObservations,
          schema: mergedSchema,
        });

        return {
          contentType: existing.contentType || contentType,
          mediaType: existing.mediaType || mediaType,
          schema: mergedSchema,
          provenance: {
            totalObservations,
            validJsonObservations,
            emptyBodyObservations: existing.provenance.emptyBodyObservations,
            nonJsonObservations: existing.provenance.nonJsonObservations,
            truncatedObservations: existing.provenance.truncatedObservations,
            firstObservedAt: Math.min(existing.provenance.firstObservedAt, txTime),
            lastObservedAt: Math.max(existing.provenance.lastObservedAt, txTime),
            transactionIds,
            samplePayloads,
            confidence,
          },
        };
      }

      const confidence = ConfidenceEvaluator.evaluate({
        totalObservations: 1,
        validJsonObservations: 1,
        emptyBodyObservations: 0,
        nonJsonObservations: 0,
        schema: inferred,
      });

      return {
        contentType,
        mediaType,
        schema: inferred,
        provenance: {
          totalObservations: 1,
          validJsonObservations: 1,
          emptyBodyObservations: 0,
          nonJsonObservations: 0,
          firstObservedAt: txTime,
          lastObservedAt: txTime,
          transactionIds: [txId],
          samplePayloads: [sanitizedSnippet],
          confidence,
        },
      };
    }

    // Invalid JSON, payload too large, or non-JSON content type
    if (existing) {
      const totalObservations = existing.provenance.totalObservations + 1;
      const nonJsonObservations = existing.provenance.nonJsonObservations + 1;
      const transactionIds = this.appendTransactionId(existing.provenance.transactionIds, txId);
      const confidence = ConfidenceEvaluator.evaluate({
        totalObservations,
        validJsonObservations: existing.provenance.validJsonObservations,
        emptyBodyObservations: existing.provenance.emptyBodyObservations,
        nonJsonObservations,
        truncatedObservations: existing.provenance.truncatedObservations,
        schema: existing.schema,
      });

      return {
        ...existing,
        provenance: {
          ...existing.provenance,
          totalObservations,
          nonJsonObservations,
          transactionIds,
          lastObservedAt: Math.max(existing.provenance.lastObservedAt, txTime),
          confidence,
        },
      };
    }

    const confidence = ConfidenceEvaluator.evaluate({
      totalObservations: 1,
      validJsonObservations: 0,
      emptyBodyObservations: 0,
      nonJsonObservations: 1,
      schema: { type: 'any' },
    });

    return {
      contentType,
      mediaType,
      schema: { type: 'any' },
      provenance: {
        totalObservations: 1,
        validJsonObservations: 0,
        emptyBodyObservations: 0,
        nonJsonObservations: 1,
        firstObservedAt: txTime,
        lastObservedAt: txTime,
        transactionIds: [txId],
        samplePayloads: [sanitizedSnippet],
        confidence,
      },
    };
  }

  private processResponse(
    transaction: CapturedTransaction,
    existing: InferredResponseDefinition | undefined,
    contentType: string,
    mediaType: string,
    txTime: number
  ): InferredResponseDefinition | undefined {
    if (!transaction.response) return undefined;

    const statusCode = transaction.response.status;
    const rawBody = transaction.response.body;
    const isTruncated = Boolean(transaction.response.bodyTruncated);
    const txId = transaction.id;

    // 1. Guard against truncated bodies: Never infer partial bodies as complete schemas
    if (isTruncated) {
      const sanitizedSnippet = this.redactor.sanitizePayloadString(rawBody, 100);
      if (existing) {
        const totalObservations = existing.provenance.totalObservations + 1;
        const nonJsonObservations = existing.provenance.nonJsonObservations + 1;
        const truncatedObservations = (existing.provenance.truncatedObservations ?? 0) + 1;
        const transactionIds = this.appendTransactionId(existing.provenance.transactionIds, txId);
        const confidence = ConfidenceEvaluator.evaluate({
          totalObservations,
          validJsonObservations: existing.provenance.validJsonObservations,
          emptyBodyObservations: existing.provenance.emptyBodyObservations,
          nonJsonObservations,
          truncatedObservations,
          schema: existing.schema,
        });

        return {
          ...existing,
          provenance: {
            ...existing.provenance,
            totalObservations,
            nonJsonObservations,
            truncatedObservations,
            transactionIds,
            lastObservedAt: Math.max(existing.provenance.lastObservedAt, txTime),
            confidence,
          },
        };
      }

      const confidence = ConfidenceEvaluator.evaluate({
        totalObservations: 1,
        validJsonObservations: 0,
        emptyBodyObservations: 0,
        nonJsonObservations: 1,
        truncatedObservations: 1,
        schema: { type: 'any' },
      });

      return {
        statusCode,
        contentType,
        mediaType,
        schema: { type: 'any' },
        provenance: {
          totalObservations: 1,
          validJsonObservations: 0,
          emptyBodyObservations: 0,
          nonJsonObservations: 1,
          truncatedObservations: 1,
          firstObservedAt: txTime,
          lastObservedAt: txTime,
          transactionIds: [txId],
          samplePayloads: sanitizedSnippet ? [sanitizedSnippet] : [],
          confidence,
        },
      };
    }

    // 2. Empty response body (e.g. 204 No Content, 304 Not Modified)
    if (rawBody === undefined || rawBody === null || rawBody.trim() === '') {
      if (existing) {
        const totalObservations = existing.provenance.totalObservations + 1;
        const emptyBodyObservations = existing.provenance.emptyBodyObservations + 1;
        const transactionIds = this.appendTransactionId(existing.provenance.transactionIds, txId);
        const confidence = ConfidenceEvaluator.evaluate({
          totalObservations,
          validJsonObservations: existing.provenance.validJsonObservations,
          emptyBodyObservations,
          nonJsonObservations: existing.provenance.nonJsonObservations,
          truncatedObservations: existing.provenance.truncatedObservations,
          schema: existing.schema,
        });

        return {
          ...existing,
          provenance: {
            ...existing.provenance,
            totalObservations,
            emptyBodyObservations,
            transactionIds,
            lastObservedAt: Math.max(existing.provenance.lastObservedAt, txTime),
            confidence,
          },
        };
      }

      const confidence = ConfidenceEvaluator.evaluate({
        totalObservations: 1,
        validJsonObservations: 0,
        emptyBodyObservations: 1,
        nonJsonObservations: 0,
        schema: { type: 'null', isNullable: true },
      });

      return {
        statusCode,
        contentType,
        mediaType,
        schema: { type: 'null', isNullable: true },
        provenance: {
          totalObservations: 1,
          validJsonObservations: 0,
          emptyBodyObservations: 1,
          nonJsonObservations: 0,
          firstObservedAt: txTime,
          lastObservedAt: txTime,
          transactionIds: [txId],
          samplePayloads: [],
          confidence,
        },
      };
    }

    // 3. Normal Non-Empty Response Body
    const parseResult = ContentDetector.parseJson(
      rawBody,
      contentType,
      this.maxPayloadSizeBytes
    );

    const sanitizedSnippet = this.redactor.sanitizePayloadString(rawBody, 100);

    if (parseResult.isValidJson) {
      const inferred = this.inferencer.infer(parseResult.data);

      if (existing) {
        const mergedSchema = this.merger.merge(existing.schema, inferred);
        const samplePayloads = existing.provenance.samplePayloads.includes(sanitizedSnippet)
          ? existing.provenance.samplePayloads
          : [...existing.provenance.samplePayloads, sanitizedSnippet].slice(-this.maxRetainedSamples);
        const transactionIds = this.appendTransactionId(existing.provenance.transactionIds, txId);

        const totalObservations = existing.provenance.totalObservations + 1;
        const validJsonObservations = existing.provenance.validJsonObservations + 1;
        const confidence = ConfidenceEvaluator.evaluate({
          totalObservations,
          validJsonObservations,
          emptyBodyObservations: existing.provenance.emptyBodyObservations,
          nonJsonObservations: existing.provenance.nonJsonObservations,
          truncatedObservations: existing.provenance.truncatedObservations,
          schema: mergedSchema,
        });

        return {
          statusCode,
          contentType: existing.contentType || contentType,
          mediaType: existing.mediaType || mediaType,
          schema: mergedSchema,
          provenance: {
            totalObservations,
            validJsonObservations,
            emptyBodyObservations: existing.provenance.emptyBodyObservations,
            nonJsonObservations: existing.provenance.nonJsonObservations,
            truncatedObservations: existing.provenance.truncatedObservations,
            firstObservedAt: Math.min(existing.provenance.firstObservedAt, txTime),
            lastObservedAt: Math.max(existing.provenance.lastObservedAt, txTime),
            transactionIds,
            samplePayloads,
            confidence,
          },
        };
      }

      const confidence = ConfidenceEvaluator.evaluate({
        totalObservations: 1,
        validJsonObservations: 1,
        emptyBodyObservations: 0,
        nonJsonObservations: 0,
        schema: inferred,
      });

      return {
        statusCode,
        contentType,
        mediaType,
        schema: inferred,
        provenance: {
          totalObservations: 1,
          validJsonObservations: 1,
          emptyBodyObservations: 0,
          nonJsonObservations: 0,
          firstObservedAt: txTime,
          lastObservedAt: txTime,
          transactionIds: [txId],
          samplePayloads: [sanitizedSnippet],
          confidence,
        },
      };
    }

    // 4. Invalid JSON, payload too large, or non-JSON content type (e.g. text/html)
    if (existing) {
      const totalObservations = existing.provenance.totalObservations + 1;
      const nonJsonObservations = existing.provenance.nonJsonObservations + 1;
      const transactionIds = this.appendTransactionId(existing.provenance.transactionIds, txId);
      const confidence = ConfidenceEvaluator.evaluate({
        totalObservations,
        validJsonObservations: existing.provenance.validJsonObservations,
        emptyBodyObservations: existing.provenance.emptyBodyObservations,
        nonJsonObservations,
        truncatedObservations: existing.provenance.truncatedObservations,
        schema: existing.schema,
      });

      return {
        ...existing,
        provenance: {
          ...existing.provenance,
          totalObservations,
          nonJsonObservations,
          transactionIds,
          lastObservedAt: Math.max(existing.provenance.lastObservedAt, txTime),
          confidence,
        },
      };
    }

    const confidence = ConfidenceEvaluator.evaluate({
      totalObservations: 1,
      validJsonObservations: 0,
      emptyBodyObservations: 0,
      nonJsonObservations: 1,
      schema: { type: 'any' },
    });

    return {
      statusCode,
      contentType,
      mediaType,
      schema: { type: 'any' },
      provenance: {
        totalObservations: 1,
        validJsonObservations: 0,
        emptyBodyObservations: 0,
        nonJsonObservations: 1,
        firstObservedAt: txTime,
        lastObservedAt: txTime,
        transactionIds: [txId],
        samplePayloads: [sanitizedSnippet],
        confidence,
      },
    };
  }

  private appendTransactionId(list: readonly string[], newId: string): readonly string[] {
    if (list.includes(newId)) return list;
    const updated = [...list, newId];
    if (updated.length > this.maxRetainedTransactions) {
      return updated.slice(-this.maxRetainedTransactions);
    }
    return updated;
  }
}
