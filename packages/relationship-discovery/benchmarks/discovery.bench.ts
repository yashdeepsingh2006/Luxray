import os from 'node:os';
import { performance } from 'node:perf_hooks';
import {
  RelationshipDiscoveryEngine,
  type DiscoveryMetrics,
  type EndpointInput,
} from '../dist/index.js';
import type { EndpointSchemaAggregate, InferredSchema } from '@luxray/shared';

interface BenchmarkRunResult {
  readonly size: number;
  readonly run: number;
  readonly totalTimeMs: number;
  readonly extractionTimeMs: number;
  readonly scoringTimeMs: number;
  readonly evaluatedPairs: number;
  readonly prunedPairs: number;
  readonly evaluatedIdentifierComparisons: number;
  readonly discoveredRelationships: number;
  readonly heapUsedDeltaMb: number;
  readonly peakRssMb: number;
}

interface BenchmarkSummary {
  readonly size: number;
  readonly medianTotalTimeMs: number;
  readonly minTotalTimeMs: number;
  readonly maxTotalTimeMs: number;
  readonly medianExtractionTimeMs: number;
  readonly medianScoringTimeMs: number;
  readonly evaluatedPairs: number;
  readonly prunedPairs: number;
  readonly evaluatedIdentifierComparisons: number;
  readonly discoveredRelationships: number;
  readonly medianHeapUsedDeltaMb: number;
  readonly peakRssMb: number;
}

const DOMAIN_ENTITIES = [
  { name: 'user', plural: 'users', param: 'userId', altParam: 'user_id' },
  { name: 'account', plural: 'accounts', param: 'accountId', altParam: 'account_id' },
  { name: 'org', plural: 'orgs', param: 'orgId', altParam: 'org_id' },
  { name: 'team', plural: 'teams', param: 'teamId', altParam: 'team_id' },
  { name: 'project', plural: 'projects', param: 'projectId', altParam: 'project_id' },
  { name: 'task', plural: 'tasks', param: 'taskId', altParam: 'task_id' },
  { name: 'comment', plural: 'comments', param: 'commentId', altParam: 'comment_id' },
  { name: 'invoice', plural: 'invoices', param: 'invoiceId', altParam: 'invoice_id' },
  { name: 'payment', plural: 'payments', param: 'paymentId', altParam: 'payment_id' },
  { name: 'order', plural: 'orders', param: 'orderId', altParam: 'order_id' },
  { name: 'product', plural: 'products', param: 'productId', altParam: 'product_id' },
  { name: 'category', plural: 'categories', param: 'categoryId', altParam: 'category_id' },
  { name: 'subscription', plural: 'subscriptions', param: 'subscriptionId', altParam: 'subscription_id' },
  { name: 'notification', plural: 'notifications', param: 'notificationId', altParam: 'notification_id' },
  { name: 'session', plural: 'sessions', param: 'sessionId', altParam: 'session_id' },
  { name: 'audit_log', plural: 'audit_logs', param: 'auditLogId', altParam: 'audit_log_id' },
  { name: 'webhook', plural: 'webhooks', param: 'webhookId', altParam: 'webhook_id' },
  { name: 'customer', plural: 'customers', param: 'customerId', altParam: 'customer_id' },
  { name: 'item', plural: 'items', param: 'itemId', altParam: 'item_id' },
  { name: 'ticket', plural: 'tickets', param: 'ticketId', altParam: 'ticket_id' },
];

function createDummySchema(
  id: string,
  properties: Record<string, { type: 'string' | 'number' | 'integer' | 'boolean' }>,
  samplesByField?: Record<string, string[]>,
): InferredSchema {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(properties)) {
    const samples = samplesByField?.[k] ?? [`val_${k}_1`, `val_${k}_2`];
    fields[k] = {
      name: k,
      schema: {
        type: v.type,
        confidence: {
          score: 0.9,
          level: 'high',
          volumeFactor: 1.0,
          parsingValidityRatio: 1.0,
          structuralStabilityRatio: 1.0,
          rationale: ['Benchmark'],
        },
      },
      isOptional: false,
      isNullable: false,
      occurrences: 10,
      totalParentObservations: 10,
      sampleValues: samples,
    };
  }

  return {
    type: 'object',
    fields,
    confidence: {
      score: 0.9,
      level: 'high',
      volumeFactor: 1.0,
      parsingValidityRatio: 1.0,
      structuralStabilityRatio: 1.0,
      rationale: ['Benchmark'],
    },
  };
}

function createResponseDef(statusCode: number, schema: InferredSchema): any {
  return {
    statusCode,
    contentType: 'application/json',
    mediaType: 'application/json',
    schema,
    provenance: {
      totalObservations: 10,
      validJsonObservations: 10,
      emptyBodyObservations: 0,
      nonJsonObservations: 0,
      firstObservedAt: Date.now() - 10000,
      lastObservedAt: Date.now(),
      transactionIds: ['tx_1', 'tx_2'],
      samplePayloads: [],
      confidence: {
        score: 0.9,
        level: 'high',
        volumeFactor: 1.0,
        parsingValidityRatio: 1.0,
        structuralStabilityRatio: 1.0,
        rationale: ['Benchmark'],
      },
    },
  };
}

function createRequestDef(schema: InferredSchema): any {
  return {
    contentType: 'application/json',
    mediaType: 'application/json',
    schema,
    provenance: {
      totalObservations: 10,
      validJsonObservations: 10,
      emptyBodyObservations: 0,
      nonJsonObservations: 0,
      firstObservedAt: Date.now() - 10000,
      lastObservedAt: Date.now(),
      transactionIds: ['tx_1', 'tx_2'],
      samplePayloads: [],
      confidence: {
        score: 0.9,
        level: 'high',
        volumeFactor: 1.0,
        parsingValidityRatio: 1.0,
        structuralStabilityRatio: 1.0,
        rationale: ['Benchmark'],
      },
    },
  };
}

/**
 * Deterministically generates synthetic REST API endpoints and schema aggregates.
 */
export function generateSyntheticApi(totalEndpoints: number): {
  endpoints: EndpointInput[];
  schemas: EndpointSchemaAggregate[];
} {
  const endpoints: EndpointInput[] = [];
  const schemas: EndpointSchemaAggregate[] = [];

  let count = 0;
  let entityIndex = 0;

  while (count < totalEndpoints) {
    const baseEntity =
      DOMAIN_ENTITIES[entityIndex % DOMAIN_ENTITIES.length]!;
    const clusterSuffix =
      entityIndex >= DOMAIN_ENTITIES.length
        ? `_${Math.floor(entityIndex / DOMAIN_ENTITIES.length)}`
        : '';
    const entityPlural = `${baseEntity.plural}${clusterSuffix}`;
    const entityParam = `${baseEntity.param}${clusterSuffix}`;
    const parentEntity =
      DOMAIN_ENTITIES[(entityIndex + 1) % DOMAIN_ENTITIES.length]!;
    const parentIdField = `${parentEntity.param}${clusterSuffix}`;

    const entityIdSample = `id_${baseEntity.name}${clusterSuffix}_1`;
    const entityIdSample2 = `id_${baseEntity.name}${clusterSuffix}_2`;
    const parentIdSample = `id_${parentEntity.name}${clusterSuffix}_1`;

    // Pattern 1: Collection GET
    if (count < totalEndpoints) {
      const epId = `ep_${count}_${entityPlural}_list`;
      endpoints.push({
        id: epId,
        method: 'GET',
        pathTemplate: `/api/v1/${entityPlural}`,
        sampleUrls: [
          `https://api.luxray.dev/api/v1/${entityPlural}?page=1&limit=20&${parentIdField}=${parentIdSample}`,
        ],
      });
      schemas.push({
        endpointId: epId,
        responses: {
          200: {
            'application/json': createResponseDef(
              200,
              createDummySchema(
                `${epId}_res`,
                {
                  id: { type: 'string' },
                  [parentIdField]: { type: 'string' },
                  name: { type: 'string' },
                },
                {
                  id: [entityIdSample, entityIdSample2],
                  [parentIdField]: [parentIdSample],
                },
              ),
            ),
          },
        },
        lastUpdatedAt: Date.now(),
      });
      count++;
    }

    // Pattern 2: Detail GET
    if (count < totalEndpoints) {
      const epId = `ep_${count}_${entityPlural}_detail`;
      endpoints.push({
        id: epId,
        method: 'GET',
        pathTemplate: `/api/v1/${entityPlural}/:${entityParam}`,
        sampleUrls: [
          `https://api.luxray.dev/api/v1/${entityPlural}/${entityIdSample}`,
          `https://api.luxray.dev/api/v1/${entityPlural}/${entityIdSample2}`,
        ],
      });
      schemas.push({
        endpointId: epId,
        responses: {
          200: {
            'application/json': createResponseDef(
              200,
              createDummySchema(
                `${epId}_res`,
                {
                  id: { type: 'string' },
                  [parentIdField]: { type: 'string' },
                  name: { type: 'string' },
                  status: { type: 'string' },
                },
                {
                  id: [entityIdSample, entityIdSample2],
                  [parentIdField]: [parentIdSample],
                },
              ),
            ),
          },
        },
        lastUpdatedAt: Date.now(),
      });
      count++;
    }

    // Pattern 3: Create POST
    if (count < totalEndpoints) {
      const epId = `ep_${count}_${entityPlural}_create`;
      endpoints.push({
        id: epId,
        method: 'POST',
        pathTemplate: `/api/v1/${entityPlural}`,
        sampleUrls: [`https://api.luxray.dev/api/v1/${entityPlural}`],
      });
      schemas.push({
        endpointId: epId,
        request: createRequestDef(
          createDummySchema(
            `${epId}_req`,
            {
              [parentIdField]: { type: 'string' },
              name: { type: 'string' },
            },
            {
              [parentIdField]: [parentIdSample],
            },
          ),
        ),
        responses: {
          201: {
            'application/json': createResponseDef(
              201,
              createDummySchema(
                `${epId}_res`,
                {
                  id: { type: 'string' },
                  [parentIdField]: { type: 'string' },
                  name: { type: 'string' },
                },
                {
                  id: [entityIdSample, entityIdSample2],
                  [parentIdField]: [parentIdSample],
                },
              ),
            ),
          },
        },
        lastUpdatedAt: Date.now(),
      });
      count++;
    }

    // Pattern 4: Update PUT/PATCH
    if (count < totalEndpoints) {
      const epId = `ep_${count}_${entityPlural}_update`;
      endpoints.push({
        id: epId,
        method: 'PUT',
        pathTemplate: `/api/v1/${entityPlural}/:${entityParam}`,
        sampleUrls: [`https://api.luxray.dev/api/v1/${entityPlural}/${entityIdSample}`],
      });
      count++;
    }

    // Pattern 5: Delete DELETE
    if (count < totalEndpoints) {
      const epId = `ep_${count}_${entityPlural}_delete`;
      endpoints.push({
        id: epId,
        method: 'DELETE',
        pathTemplate: `/api/v1/${entityPlural}/:${entityParam}`,
        sampleUrls: [`https://api.luxray.dev/api/v1/${entityPlural}/${entityIdSample}`],
      });
      count++;
    }

    // Pattern 6: Nested Subresource Collection GET
    if (count < totalEndpoints) {
      const subEntity =
        DOMAIN_ENTITIES[(entityIndex + 2) % DOMAIN_ENTITIES.length]!;
      const subEntityPlural = `${subEntity.plural}${clusterSuffix}`;
      const epId = `ep_${count}_${entityPlural}_sub_${subEntityPlural}`;
      endpoints.push({
        id: epId,
        method: 'GET',
        pathTemplate: `/api/v1/${entityPlural}/:${entityParam}/${subEntityPlural}`,
        sampleUrls: [
          `https://api.luxray.dev/api/v1/${entityPlural}/${entityIdSample}/${subEntityPlural}`,
        ],
      });
      count++;
    }

    // Pattern 7: Nested Subresource Detail GET
    if (count < totalEndpoints) {
      const subEntity =
        DOMAIN_ENTITIES[(entityIndex + 2) % DOMAIN_ENTITIES.length]!;
      const subEntityPlural = `${subEntity.plural}${clusterSuffix}`;
      const subParam = `${subEntity.param}${clusterSuffix}`;
      const subIdSample = `id_${subEntity.name}${clusterSuffix}_1`;
      const epId = `ep_${count}_${entityPlural}_sub_${subEntityPlural}_detail`;
      endpoints.push({
        id: epId,
        method: 'GET',
        pathTemplate: `/api/v1/${entityPlural}/:${entityParam}/${subEntityPlural}/:${subParam}`,
        sampleUrls: [
          `https://api.luxray.dev/api/v1/${entityPlural}/${entityIdSample}/${subEntityPlural}/${subIdSample}`,
        ],
      });
      count++;
    }

    // Pattern 8: Action POST
    if (count < totalEndpoints) {
      const action = count % 2 === 0 ? 'activate' : 'archive';
      const epId = `ep_${count}_${entityPlural}_${action}`;
      endpoints.push({
        id: epId,
        method: 'POST',
        pathTemplate: `/api/v1/${entityPlural}/:${entityParam}/${action}`,
        sampleUrls: [
          `https://api.luxray.dev/api/v1/${entityPlural}/${entityIdSample}/${action}`,
        ],
      });
      count++;
    }

    entityIndex++;
  }

  return { endpoints, schemas };
}

/**
 * Deterministically generates a dense synthetic REST API dataset where all domain
 * entities share common cross-resource references (e.g. orgId, userId).
 * Tests inverted-index bucket density, selectivity, and pair-pruning resilience.
 */
export function generateDenseSyntheticApi(totalEndpoints: number): {
  endpoints: EndpointInput[];
  schemas: EndpointSchemaAggregate[];
} {
  const endpoints: EndpointInput[] = [];
  const schemas: EndpointSchemaAggregate[] = [];

  let count = 0;
  let entityIndex = 0;

  while (count < totalEndpoints) {
    const baseEntity = DOMAIN_ENTITIES[entityIndex % DOMAIN_ENTITIES.length]!;
    const clusterSuffix =
      entityIndex >= DOMAIN_ENTITIES.length
        ? `_${Math.floor(entityIndex / DOMAIN_ENTITIES.length)}`
        : '';
    const entityPlural = `${baseEntity.plural}${clusterSuffix}`;
    const entityParam = `${baseEntity.param}${clusterSuffix}`;

    const entityIdSample = `id_${baseEntity.name}${clusterSuffix}_1`;
    const entityIdSample2 = `id_${baseEntity.name}${clusterSuffix}_2`;

    // Dense shared foreign keys across all entities:
    const orgIdSample = 'org_enterprise_root_1';
    const userIdSample = 'usr_admin_global_1';

    // 1. Collection GET (Dense)
    if (count < totalEndpoints) {
      const epId = `ep_dense_${count}_${entityPlural}_list`;
      endpoints.push({
        id: epId,
        method: 'GET',
        pathTemplate: `/api/v1/${entityPlural}`,
        sampleUrls: [
          `https://api.luxray.dev/api/v1/${entityPlural}?orgId=${orgIdSample}&userId=${userIdSample}`,
        ],
      });
      schemas.push({
        endpointId: epId,
        responses: {
          200: {
            'application/json': createResponseDef(
              200,
              createDummySchema(
                `${epId}_res`,
                {
                  id: { type: 'string' },
                  orgId: { type: 'string' },
                  userId: { type: 'string' },
                  name: { type: 'string' },
                },
                {
                  id: [entityIdSample, entityIdSample2],
                  orgId: [orgIdSample],
                  userId: [userIdSample],
                },
              ),
            ),
          },
        },
        lastUpdatedAt: Date.now(),
      });
      count++;
    }

    // 2. Detail GET (Dense)
    if (count < totalEndpoints) {
      const epId = `ep_dense_${count}_${entityPlural}_detail`;
      endpoints.push({
        id: epId,
        method: 'GET',
        pathTemplate: `/api/v1/${entityPlural}/:${entityParam}`,
        sampleUrls: [
          `https://api.luxray.dev/api/v1/${entityPlural}/${entityIdSample}`,
        ],
      });
      schemas.push({
        endpointId: epId,
        responses: {
          200: {
            'application/json': createResponseDef(
              200,
              createDummySchema(
                `${epId}_res`,
                {
                  id: { type: 'string' },
                  orgId: { type: 'string' },
                  userId: { type: 'string' },
                  name: { type: 'string' },
                },
                {
                  id: [entityIdSample, entityIdSample2],
                  orgId: [orgIdSample],
                  userId: [userIdSample],
                },
              ),
            ),
          },
        },
        lastUpdatedAt: Date.now(),
      });
      count++;
    }

    entityIndex++;
  }

  return { endpoints, schemas };
}

function calculateMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export async function runBenchmarks(): Promise<BenchmarkSummary[]> {
  const sizes = [100, 1000, 5000, 10000];
  const summaries: BenchmarkSummary[] = [];

  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model ?? 'Unknown CPU';
  const totalRamGb = (os.totalmem() / (1024 * 1024 * 1024)).toFixed(2);

  console.log('='.repeat(108));
  console.log(' Luxray API Relationship Discovery Engine — Performance Benchmarks');
  console.log(` Environment: Node.js ${process.version} | ${process.platform} (${process.arch})`);
  console.log(` Hardware: ${cpuModel} (${cpus.length} cores) | ${totalRamGb} GB RAM`);
  console.log(' Warm-up Policy: 1 unmeasured warm-up run per dataset, followed by 3 measured runs');
  console.log('='.repeat(108));

  for (const size of sizes) {
    console.log(`\nGenerating synthetic REST API dataset for N = ${size} endpoints...`);
    const dataset = generateSyntheticApi(size);

    // Warm-up run (unmeasured)
    const warmUpEngine = new RelationshipDiscoveryEngine({
      fingerprintSecret: 'warmup-secret-key-123',
      minConfidence: 0.3,
    });
    warmUpEngine.registerEndpoints(dataset.endpoints);
    warmUpEngine.registerSchemas(dataset.schemas);
    warmUpEngine.discoverRelationshipsWithMetrics();

    const runs: BenchmarkRunResult[] = [];
    let peakRss = 0;

    for (let run = 1; run <= 3; run++) {
      if (global.gc) {
        global.gc();
      }

      const memBefore = process.memoryUsage().heapUsed;

      const engine = new RelationshipDiscoveryEngine({
        fingerprintSecret: 'benchmark-secret-key-123',
        minConfidence: 0.3,
      });

      engine.registerEndpoints(dataset.endpoints);
      engine.registerSchemas(dataset.schemas);

      const { relationships, metrics } = engine.discoverRelationshipsWithMetrics();

      const memAfter = process.memoryUsage().heapUsed;
      const currentRss = process.memoryUsage().rss / (1024 * 1024);
      if (currentRss > peakRss) peakRss = currentRss;

      const heapDeltaMb = Math.max(0, memAfter - memBefore) / (1024 * 1024);

      runs.push({
        size,
        run,
        totalTimeMs: metrics.totalTimeMs,
        extractionTimeMs: metrics.extractionTimeMs,
        scoringTimeMs: metrics.scoringTimeMs,
        evaluatedPairs: metrics.evaluatedPairs,
        prunedPairs: metrics.prunedPairs,
        evaluatedIdentifierComparisons: metrics.evaluatedIdentifierComparisons,
        discoveredRelationships: metrics.discoveredRelationships,
        heapUsedDeltaMb: heapDeltaMb,
        peakRssMb: currentRss,
      });

      console.log(
        `  Run ${run}: ${metrics.totalTimeMs.toFixed(2)}ms (Extract: ${metrics.extractionTimeMs.toFixed(2)}ms, Score: ${metrics.scoringTimeMs.toFixed(2)}ms) | Discovered: ${metrics.discoveredRelationships} | Heap Δ: ${heapDeltaMb.toFixed(2)} MB | RSS: ${currentRss.toFixed(1)} MB`,
      );
    }

    const firstRun = runs[0]!;
    const times = runs.map((r) => r.totalTimeMs);
    const summary: BenchmarkSummary = {
      size,
      medianTotalTimeMs: calculateMedian(times),
      minTotalTimeMs: Math.min(...times),
      maxTotalTimeMs: Math.max(...times),
      medianExtractionTimeMs: calculateMedian(runs.map((r) => r.extractionTimeMs)),
      medianScoringTimeMs: calculateMedian(runs.map((r) => r.scoringTimeMs)),
      evaluatedPairs: firstRun.evaluatedPairs,
      prunedPairs: firstRun.prunedPairs,
      evaluatedIdentifierComparisons: firstRun.evaluatedIdentifierComparisons,
      discoveredRelationships: firstRun.discoveredRelationships,
      medianHeapUsedDeltaMb: calculateMedian(runs.map((r) => r.heapUsedDeltaMb)),
      peakRssMb: peakRss,
    };

    summaries.push(summary);
  }

  // Dense Synthetic Benchmark
  console.log('\n' + '-'.repeat(108));
  console.log(' DENSE REFERENCE BENCHMARK (N = 500 with shared orgId and userId cross-references)');
  console.log('-'.repeat(108));
  const denseDataset = generateDenseSyntheticApi(500);
  const denseEngine = new RelationshipDiscoveryEngine({
    fingerprintSecret: 'benchmark-secret-key-123',
    minConfidence: 0.3,
  });
  denseEngine.registerEndpoints(denseDataset.endpoints);
  denseEngine.registerSchemas(denseDataset.schemas);
  const denseStart = performance.now();
  const denseMetrics = denseEngine.discoverRelationshipsWithMetrics().metrics;
  const denseRss = process.memoryUsage().rss / (1024 * 1024);
  console.log(
    `Dense N=500: Total: ${denseMetrics.totalTimeMs.toFixed(2)}ms | Pairs Eval: ${denseMetrics.evaluatedPairs} | Pruned: ${denseMetrics.prunedPairs} | Rels: ${denseMetrics.discoveredRelationships} | RSS: ${denseRss.toFixed(1)} MB`,
  );

  console.log('\n' + '='.repeat(108));
  console.log(' BENCHMARK SUMMARY (Median of 3 runs + Spread)');
  console.log('='.repeat(108));
  console.log(
    'Endpoints | Median Time (Spread)       | Extract Time | Score Time | Pairs Eval | Pairs Pruned  | Id Comps | Rels Found | Heap Δ (MB) | Peak RSS',
  );
  console.log('-'.repeat(108));
  for (const s of summaries) {
    const totalPossible = s.size * (s.size - 1);
    const prunePercent = totalPossible > 0 ? ((s.prunedPairs / totalPossible) * 100).toFixed(1) : '0';
    const spreadStr = `${s.medianTotalTimeMs.toFixed(1)}ms [${s.minTotalTimeMs.toFixed(1)}-${s.maxTotalTimeMs.toFixed(1)}]`;
    console.log(
      `${String(s.size).padEnd(9)} | ` +
        `${spreadStr.padEnd(26)} | ` +
        `${s.medianExtractionTimeMs.toFixed(1).padStart(9)}ms | ` +
        `${s.medianScoringTimeMs.toFixed(1).padStart(7)}ms | ` +
        `${String(s.evaluatedPairs).padStart(10)} | ` +
        `${String(s.prunedPairs).padStart(9)} (${prunePercent}%) | ` +
        `${String(s.evaluatedIdentifierComparisons).padStart(8)} | ` +
        `${String(s.discoveredRelationships).padStart(10)} | ` +
        `${s.medianHeapUsedDeltaMb.toFixed(2).padStart(8)} MB | ` +
        `${s.peakRssMb.toFixed(1).padStart(7)} MB`,
    );
  }
  console.log('='.repeat(108));

  return summaries;
}

if (process.argv[1]?.endsWith('discovery.bench.ts') || process.argv[1]?.endsWith('discovery.bench.js')) {
  runBenchmarks().catch((err) => {
    console.error('Benchmark failed:', err);
    process.exit(1);
  });
}
