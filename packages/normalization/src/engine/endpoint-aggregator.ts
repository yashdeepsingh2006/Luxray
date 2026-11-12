import type {
  CapturedTransaction,
  EndpointAggregate,
  QueryParamMetadata,
} from '@luxray/shared';
import { EndpointNormalizer } from './endpoint-normalizer.js';
import { QueryAnalyzer } from '../query/query-analyzer.js';

interface MutableAggregate {
  aggregate: EndpointAggregate;
  transactions: CapturedTransaction[];
  latencies: number[];
}

/**
 * Aggregates raw CapturedTransactions into structured API endpoint intelligence.
 * Tracks observation counts, latency profiles, status distributions, and query schemas.
 */
export class EndpointAggregator {
  private readonly normalizer: EndpointNormalizer;
  private readonly aggregates = new Map<string, MutableAggregate>();

  constructor(normalizer?: EndpointNormalizer) {
    this.normalizer = normalizer ?? new EndpointNormalizer();
  }

  /**
   * Ingests a single captured transaction, updating or creating an EndpointAggregate.
   */
  public ingest(transaction: CapturedTransaction): EndpointAggregate {
    const method = String(transaction.request.method);
    const normalized = this.normalizer.normalize(transaction.request.url, method);
    const endpointId = normalized.identity.id;
    const timestamp = transaction.request.timestamp || Date.now();

    const existing = this.aggregates.get(endpointId);

    if (!existing) {
      // First observation
      const isSuccess =
        transaction.status === 'completed' &&
        (!transaction.response ||
          (transaction.response.status >= 200 && transaction.response.status < 400));

      const statusCodes: Record<number, number> = {};
      if (transaction.response?.status) {
        statusCodes[transaction.response.status] = 1;
      }

      // Initialize query params
      const queryParams: Record<string, QueryParamMetadata> = {};
      for (const [key, values] of Object.entries(normalized.queryParameters)) {
        queryParams[key] = QueryAnalyzer.merge(key, undefined, values, 1);
      }

      const durationMs = transaction.timing.durationMs;
      const latencies = durationMs !== undefined ? [durationMs] : [];

      const newAggregate: EndpointAggregate = {
        identity: normalized.identity,
        observationCount: 1,
        firstObservedAt: timestamp,
        lastObservedAt: timestamp,
        statusCodes,
        successCount: isSuccess ? 1 : 0,
        failureCount: isSuccess ? 0 : 1,
        latency:
          durationMs !== undefined
            ? { minMs: durationMs, maxMs: durationMs, avgMs: durationMs }
            : undefined,
        queryParams,
        sampleUrls: [transaction.request.url],
        transactionIds: [transaction.id],
      };

      this.aggregates.set(endpointId, {
        aggregate: newAggregate,
        transactions: [transaction],
        latencies,
      });

      return newAggregate;
    }

    // Subsequent observations: mutate state
    const current = existing.aggregate;
    const observationCount = current.observationCount + 1;
    const firstObservedAt = Math.min(current.firstObservedAt, timestamp);
    const lastObservedAt = Math.max(current.lastObservedAt, timestamp);

    // Update status code counts
    const statusCodes = { ...current.statusCodes };
    if (transaction.response?.status) {
      const code = transaction.response.status;
      statusCodes[code] = (statusCodes[code] ?? 0) + 1;
    }

    const isSuccess =
      transaction.status === 'completed' &&
      (!transaction.response ||
        (transaction.response.status >= 200 && transaction.response.status < 400));

    const successCount = current.successCount + (isSuccess ? 1 : 0);
    const failureCount = current.failureCount + (isSuccess ? 0 : 1);

    // Update latency metrics
    if (transaction.timing.durationMs !== undefined) {
      existing.latencies.push(transaction.timing.durationMs);
    }

    let latency = current.latency;
    if (existing.latencies.length > 0) {
      const sorted = [...existing.latencies].sort((a, b) => a - b);
      const minMs = sorted[0]!;
      const maxMs = sorted[sorted.length - 1]!;
      const sum = sorted.reduce((acc, val) => acc + val, 0);
      const avgMs = Math.round((sum / sorted.length) * 10) / 10;
      latency = { minMs, maxMs, avgMs };
    }

    // Update query parameters
    const updatedQueryParams: Record<string, QueryParamMetadata> = { ...current.queryParams };
    for (const [key, values] of Object.entries(normalized.queryParameters)) {
      updatedQueryParams[key] = QueryAnalyzer.merge(
        key,
        updatedQueryParams[key],
        values,
        observationCount
      );
    }

    // Recalculate required flag for all query params against total observations
    for (const [key, meta] of Object.entries(updatedQueryParams)) {
      if (meta.occurrences !== observationCount) {
        updatedQueryParams[key] = { ...meta, required: false };
      }
    }

    // Retain bounded sample URLs (max 5)
    const sampleUrls = current.sampleUrls.includes(transaction.request.url)
      ? current.sampleUrls
      : current.sampleUrls.length < 5
        ? [...current.sampleUrls, transaction.request.url]
        : current.sampleUrls;

    // Retain transaction IDs
    const transactionIds = [...current.transactionIds, transaction.id];
    existing.transactions.push(transaction);

    const updatedAggregate: EndpointAggregate = {
      identity: current.identity,
      observationCount,
      firstObservedAt,
      lastObservedAt,
      statusCodes,
      successCount,
      failureCount,
      latency,
      queryParams: updatedQueryParams,
      sampleUrls,
      transactionIds,
    };

    existing.aggregate = updatedAggregate;
    return updatedAggregate;
  }

  /**
   * Ingests an array of transactions in sequential order.
   */
  public ingestBatch(transactions: readonly CapturedTransaction[]): readonly EndpointAggregate[] {
    for (const tx of transactions) {
      this.ingest(tx);
    }
    return this.getAll();
  }

  /**
   * Retrieves an aggregate by its unique endpoint identity string.
   */
  public get(endpointId: string): EndpointAggregate | undefined {
    return this.aggregates.get(endpointId)?.aggregate;
  }

  /**
   * Returns all aggregated endpoints.
   */
  public getAll(): readonly EndpointAggregate[] {
    return Array.from(this.aggregates.values()).map((m) => m.aggregate);
  }

  /**
   * Returns all original captured transactions associated with an endpoint.
   */
  public getTransactions(endpointId: string): readonly CapturedTransaction[] {
    return this.aggregates.get(endpointId)?.transactions ?? [];
  }

  /**
   * Filters aggregated endpoints by predicate.
   */
  public filter(predicate: (agg: EndpointAggregate) => boolean): EndpointAggregate[] {
    return this.getAll().filter(predicate);
  }

  /**
   * Finds endpoints whose normalized path contains the specified substring.
   */
  public findByPath(pathnameSubstring: string): EndpointAggregate[] {
    return this.filter((agg) => agg.identity.pathname.includes(pathnameSubstring));
  }

  public size(): number {
    return this.aggregates.size;
  }

  public clear(): void {
    this.aggregates.clear();
  }
}

