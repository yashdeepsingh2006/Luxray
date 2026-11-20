import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  CapturedTransaction,
  ExplorationOpenApiDocument,
  ExplorationOpenApiSpec,
} from '@luxray/shared';
import { EndpointAggregator, EndpointNormalizer } from '@luxray/normalization';
import {
  OpenApiGenerator,
  serializeToJson,
  serializeToYaml,
} from '@luxray/openapi-generator';
import { RelationshipDiscoveryEngine } from '@luxray/relationship-discovery';
import { SchemaInferenceEngine } from '@luxray/schema-inference';

/**
 * Budget for the two documents carried in one completion frame.
 *
 * Kafka's default record limit is 1 MiB. The structured report already takes
 * up to 64 KiB of the frame, and the envelope adds a little more, so the specs
 * are held well below the limit instead of relying on broker configuration.
 */
export const OPENAPI_TRANSPORT_BUDGET_BYTES = 768 * 1024;

/** Capture resource types that represent programmatic API traffic. */
const API_RESOURCE_TYPES = new Set(['xhr', 'fetch']);

/**
 * Resource types that are the operation itself rather than a page load.
 *
 * On an API-first host the address bar is the only client, so every endpoint a
 * crawl visits arrives as a `document` navigation. A JSON payload proves the
 * response is data, not markup, which is enough to document it.
 */
const DATA_DOCUMENT_RESOURCE_TYPES = new Set(['document']);

/** Response media types that are never API payloads worth documenting. */
const NON_API_MIME_PREFIXES = ['image/', 'audio/', 'video/', 'font/'];

export interface GenerateOpenApiSpecInput {
  readonly taskId: string;
  readonly attempt: number;
  readonly startUrl: string;
  /** Document title; usually the task name. */
  readonly title: string;
  readonly transactions: readonly CapturedTransaction[];
  readonly now?: () => number;
}

/**
 * True when a captured transaction belongs in the discovered API contract.
 *
 * The crawler captures everything the browser loaded, including images and
 * stylesheets. An OpenAPI document built from those would describe the site's
 * assets rather than its API, so only programmatic requests are considered.
 * Redirects are dropped because the hop is transport, not an operation.
 */
export function isExportableApiTransaction(transaction: CapturedTransaction): boolean {
  if (transaction.status !== 'completed') return false;
  if (!transaction.response) return false;
  if (transaction.isRedirect) return false;

  const method = String(transaction.request.method).toUpperCase();
  if (method === 'OPTIONS' || method === 'HEAD') return false;

  const status = transaction.response.status;
  if (status <= 0 || (status >= 300 && status < 400)) return false;

  try {
    const url = new URL(transaction.request.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  } catch {
    return false;
  }

  const mime = responseMimeType(transaction);
  if (NON_API_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))) return false;

  const resourceType = (transaction.resourceType ?? '').trim().toLowerCase();
  if (resourceType.length > 0) {
    if (API_RESOURCE_TYPES.has(resourceType)) return true;
    // A direct navigation to a JSON response is still an operation: API-first
    // hosts have no HTML shell to issue an XHR. HTML documents stay excluded.
    return DATA_DOCUMENT_RESOURCE_TYPES.has(resourceType) && mime.includes('json');
  }

  // Older capture records may omit the CDP resource type. Fall back to the
  // payload itself rather than silently dropping genuine API traffic.
  return mime.includes('json');
}

/**
 * Runs the deterministic discovery pipeline over an exploration's traffic and
 * serializes the result as OpenAPI 3.1.0 JSON and YAML.
 *
 * Returns null when nothing survived filtering: a crawl of a purely
 * server-rendered site has no API to document, and an empty specification
 * would be a misleading artifact.
 */
export function generateOpenApiSpec(
  input: GenerateOpenApiSpecInput,
): ExplorationOpenApiSpec | null {
  const transactions = orderTransactions(
    dedupeTransactions(input.transactions.filter(isExportableApiTransaction)),
  );
  if (transactions.length === 0) return null;

  // One normalizer instance for both engines: the schema aggregate is keyed by
  // the same endpoint identity the aggregator produced, which is what lets the
  // generator join operations to request/response schemas.
  const normalizer = new EndpointNormalizer();
  const aggregator = new EndpointAggregator(normalizer);
  const schemas = new SchemaInferenceEngine({ normalizer });

  for (const transaction of transactions) {
    aggregator.ingest(transaction);
    schemas.ingestTransaction(transaction);
  }

  const endpoints = aggregator.getAll();
  const schemaAggregates = schemas.getAllAggregates();

  const discovery = new RelationshipDiscoveryEngine();
  discovery.registerEndpoints(endpoints);
  discovery.registerSchemas(schemaAggregates);
  const relationships = discovery.discoverRelationships();

  const generator = new OpenApiGenerator({
    openApiVersion: '3.1.0',
    info: {
      title: input.title,
      version: '1.0.0',
      description:
        `Discovered by Luxray from ${transactions.length} captured API transaction(s) ` +
        `during a crawl of ${input.startUrl}.`,
    },
  });

  const generationInput = { endpoints, schemas: schemaAggregates, relationships };
  const generatedAt = (input.now ?? Date.now)();

  // One document, two serializations. The generator stamps the document with
  // its own wall-clock time; that would make the same traffic produce
  // different bytes on every run, so the crawl's clock is written instead. The
  // timestamp is metadata, not API structure, and pinning it makes a spec
  // reproducible from the same traffic.
  const document = generator.generate(generationInput);
  document['x-luxray-generated-at'] = generatedAt;

  const json = toDocument('json', 'application/json', serializeToJson(document));
  const yaml = toDocument('yaml', 'application/yaml', serializeToYaml(document));

  return {
    version: 1,
    taskId: input.taskId,
    attempt: input.attempt,
    summary: {
      version: '3.1.0',
      endpointCount: endpoints.length,
      schemaCount: schemaAggregates.length,
      relationshipCount: relationships.length,
      sourceTransactions: transactions.length,
      generatedAt,
      jsonBytes: json.byteLength,
      yamlBytes: yaml.byteLength,
      omission: null,
    },
    json,
    yaml,
  };
}

/**
 * Applies the transport budget without truncating anything.
 *
 * A partial OpenAPI document is worse than none: it looks valid while hiding
 * operations. When both documents cannot fit, their content is omitted whole
 * and the summary records the size, so the operator can still pick the files
 * up from the agent's artifact directory.
 */
export function applyOpenApiTransportBudget(
  spec: ExplorationOpenApiSpec,
  limitBytes: number = OPENAPI_TRANSPORT_BUDGET_BYTES,
): ExplorationOpenApiSpec {
  const byteLength = spec.summary.jsonBytes + spec.summary.yamlBytes;
  if (byteLength <= limitBytes) return spec;

  return {
    ...spec,
    json: null,
    yaml: null,
    summary: {
      ...spec.summary,
      omission: { reason: 'too-large', limitBytes, byteLength },
    },
  };
}

/**
 * Writes both serializations next to the crawl artifacts.
 *
 * These files are the operator's copy even when the documents are too large to
 * travel over the task stream.
 */
export async function writeOpenApiArtifacts(
  directory: string,
  spec: ExplorationOpenApiSpec,
): Promise<{ readonly jsonPath: string; readonly yamlPath: string }> {
  if (!spec.json || !spec.yaml) {
    throw new Error('OpenAPI artifact content was omitted before it could be written.');
  }

  const jsonPath = join(directory, 'openapi.json');
  const yamlPath = join(directory, 'openapi.yaml');
  await writeFile(jsonPath, spec.json.content, 'utf8');
  await writeFile(yamlPath, spec.yaml.content, 'utf8');
  return { jsonPath, yamlPath };
}

function toDocument(
  format: ExplorationOpenApiDocument['format'],
  contentType: ExplorationOpenApiDocument['contentType'],
  content: string,
): ExplorationOpenApiDocument {
  return {
    format,
    contentType,
    byteLength: Buffer.byteLength(content, 'utf8'),
    content,
  };
}

function responseMimeType(transaction: CapturedTransaction): string {
  const direct = transaction.response?.mimeType;
  if (direct) return direct.toLowerCase();

  const headers = transaction.response?.headers ?? {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === 'content-type') return value.toLowerCase();
  }
  return '';
}

function dedupeTransactions(
  transactions: readonly CapturedTransaction[],
): readonly CapturedTransaction[] {
  const seen = new Set<string>();
  const unique: CapturedTransaction[] = [];
  for (const transaction of transactions) {
    if (seen.has(transaction.id)) continue;
    seen.add(transaction.id);
    unique.push(transaction);
  }
  return unique;
}

/**
 * Visit order is whatever the capture engine produced; the pipeline needs a
 * stable order so two runs over the same traffic serialize identically.
 */
function orderTransactions(
  transactions: readonly CapturedTransaction[],
): readonly CapturedTransaction[] {
  return [...transactions].sort((left, right) => {
    const byTime = left.timing.startTime - right.timing.startTime;
    return byTime !== 0 ? byTime : left.id.localeCompare(right.id);
  });
}
