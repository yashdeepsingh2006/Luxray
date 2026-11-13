import type {
  ApiRelationship,
  DiscoveryEngineOptions,
  DiscoveryMetrics,
  EndpointAggregate,
  EndpointClassification,
  EndpointSchemaAggregate,
  EvidenceRecord,
  IdentifierCandidate,
  RelationshipType,
} from '../domain/types.js';
import {
  extractEndpointParamIdentifiers,
  extractSchemaIdentifiers,
  normalizeEndpointInput,
  type EndpointInput,
} from '../identifiers/identifier-extractor.js';
import { matchIdentifierCandidates } from '../identifiers/identifier-matcher.js';
import { classifyEndpoint } from '../resources/endpoint-classifier.js';
import {
  extractPathHierarchy,
  type PathResourceHierarchy,
} from '../resources/resource-identifier.js';
import {
  computeRelationshipConfidence,
  inferRelationshipSemantics,
  inferRelationshipType,
} from '../scoring/relationship-scorer.js';

/**
 * Extracts indexing keys for an endpoint to prune non-viable candidate pair comparisons.
 */
function extractEndpointIndexKeys(
  candidates: readonly IdentifierCandidate[],
  primaryResourceName?: string,
): Set<string> {
  const keys = new Set<string>();
  const res = primaryResourceName?.toLowerCase().replace(/[^a-z0-9]/g, '');

  for (const c of candidates) {
    const canon = c.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!canon) continue;

    if (canon === 'id' || canon === 'uuid' || canon === 'pk') {
      if (res) {
        keys.add(`${res}id`);
        keys.add(`${res}uuid`);
      } else {
        keys.add(canon);
      }
    } else {
      keys.add(canon);
    }
  }

  return keys;
}

export class RelationshipDiscoveryEngine {
  private readonly endpoints = new Map<string, EndpointInput>();
  private readonly schemas = new Map<string, EndpointSchemaAggregate>();
  private readonly classifications = new Map<string, EndpointClassification>();
  private readonly relationships = new Map<string, ApiRelationship>();
  private readonly options: DiscoveryEngineOptions;
  private lastMetrics?: DiscoveryMetrics;

  constructor(options?: DiscoveryEngineOptions) {
    this.options = {
      minConfidence: 0.3,
      maxSchemaDepth: 5,
      maxSampleValues: 50,
      stripPrefixes: [
        '/api',
        '/v1',
        '/v2',
        '/v3',
        '/v4',
        '/rest',
        '/public',
        '/internal',
      ],
      ...options,
    };
  }

  /**
   * Updates the HMAC fingerprint secret for privacy-preserving identifier matching.
   * Enables runtime key rotation without losing existing manual confirmation states.
   */
  public setFingerprintSecret(secret?: string): void {
    (this.options as { fingerprintSecret?: string }).fingerprintSecret = secret;
  }

  /**
   * Retrieves telemetry metrics from the most recent discovery run, if any.
   */
  public getLastMetrics(): DiscoveryMetrics | undefined {
    return this.lastMetrics;
  }

  /**
   * Registers a single endpoint aggregate or endpoint input.
   */
  public registerEndpoint(endpoint: EndpointAggregate | EndpointInput): void {
    const normalized = normalizeEndpointInput(endpoint);
    this.endpoints.set(normalized.id, normalized);

    // Compute classification
    const classification = classifyEndpoint(normalized, {
      stripPrefixes: this.options.stripPrefixes,
    });
    this.classifications.set(normalized.id, classification);
  }

  /**
   * Registers multiple endpoints in batch.
   */
  public registerEndpoints(
    endpoints: readonly (EndpointAggregate | EndpointInput)[],
  ): void {
    for (const ep of endpoints) {
      this.registerEndpoint(ep);
    }
  }

  /**
   * Registers a schema aggregate for an endpoint.
   */
  public registerSchema(schemaAggregate: EndpointSchemaAggregate): void {
    this.schemas.set(schemaAggregate.endpointId, schemaAggregate);
  }

  /**
   * Registers multiple schema aggregates in batch.
   */
  public registerSchemas(
    schemaAggregates: readonly EndpointSchemaAggregate[],
  ): void {
    for (const sa of schemaAggregates) {
      this.registerSchema(sa);
    }
  }

  /**
   * Retrieves the classification for a registered endpoint.
   */
  public getClassification(
    endpointId: string,
  ): EndpointClassification | undefined {
    return this.classifications.get(endpointId);
  }

  /**
   * Discovers relationships across all registered endpoints.
   */
  public discoverRelationships(
    options?: DiscoveryEngineOptions,
  ): readonly ApiRelationship[] {
    return this.discoverRelationshipsWithMetrics(options).relationships;
  }

  /**
   * Discovers relationships across all registered endpoints and returns execution metrics.
   */
  public discoverRelationshipsWithMetrics(
    options?: DiscoveryEngineOptions,
  ): { relationships: readonly ApiRelationship[]; metrics: DiscoveryMetrics } {
    const startTime = performance.now();
    const opts = { ...this.options, ...options };
    const endpointList = Array.from(this.endpoints.values());
    const minConfidence = opts.minConfidence ?? 0.3;

    // Cache pre-computed path hierarchies for each endpoint (O(N) instead of O(N^2))
    const endpointHierarchies = new Map<string, PathResourceHierarchy>();
    for (const ep of endpointList) {
      endpointHierarchies.set(
        ep.id,
        extractPathHierarchy(ep.pathTemplate, {
          stripPrefixes: opts.stripPrefixes,
        }),
      );
    }

    // Cache extracted identifiers per endpoint
    const endpointIdentifiers = new Map<string, IdentifierCandidate[]>();
    for (const ep of endpointList) {
      const paramIds = extractEndpointParamIdentifiers(ep, opts);
      const schemaAggregate = this.schemas.get(ep.id);
      const schemaIds = schemaAggregate
        ? extractSchemaIdentifiers(ep.id, schemaAggregate, opts)
        : [];
      endpointIdentifiers.set(ep.id, [...paramIds, ...schemaIds]);
    }

    // Build resource and identifier indices to prune non-viable candidate pairs
    const endpointsByResource = new Map<string, number[]>();
    const endpointsByIdKey = new Map<string, number[]>();

    for (let i = 0; i < endpointList.length; i++) {
      const ep = endpointList[i]!;
      const hier = endpointHierarchies.get(ep.id)!;
      const ids = endpointIdentifiers.get(ep.id) ?? [];

      if (hier.primaryResource?.name) {
        const resKey = hier.primaryResource.name.toLowerCase();
        const list = endpointsByResource.get(resKey) ?? [];
        list.push(i);
        endpointsByResource.set(resKey, list);
      }

      const keys = extractEndpointIndexKeys(ids, hier.primaryResource?.name);
      for (const key of keys) {
        const list = endpointsByIdKey.get(key) ?? [];
        list.push(i);
        endpointsByIdKey.set(key, list);
      }
    }

    const extractionTimeMs = performance.now() - startTime;
    const scoringStartTime = performance.now();

    const newlyDiscovered = new Map<string, ApiRelationship>();
    const now = Date.now();
    let evaluatedPairs = 0;
    let evaluatedIdentifierComparisons = 0;

    for (let i = 0; i < endpointList.length; i++) {
      const epA = endpointList[i]!;
      const classA = this.classifications.get(epA.id);
      const idsA = endpointIdentifiers.get(epA.id) ?? [];
      const hierA = endpointHierarchies.get(epA.id)!;

      // Identify candidate target endpoints via index lookup
      const candidateTargets = new Set<number>();

      if (hierA.primaryResource?.name) {
        const resMatches = endpointsByResource.get(
          hierA.primaryResource.name.toLowerCase(),
        );
        if (resMatches) {
          for (const idx of resMatches) {
            if (idx !== i) candidateTargets.add(idx);
          }
        }
      }

      const keysA = extractEndpointIndexKeys(idsA, hierA.primaryResource?.name);
      for (const key of keysA) {
        const idMatches = endpointsByIdKey.get(key);
        if (idMatches) {
          for (const idx of idMatches) {
            if (idx !== i) candidateTargets.add(idx);
          }
        }
      }

      for (const j of candidateTargets) {
        evaluatedPairs++;
        const epB = endpointList[j]!;
        const classB = this.classifications.get(epB.id);
        const idsB = endpointIdentifiers.get(epB.id) ?? [];
        const hierB = endpointHierarchies.get(epB.id)!;

        // ---------------------------------------------------------------------
        // 1. Structural Hierarchy Discovery (PARENT_CHILD)
        // ---------------------------------------------------------------------
        if (
          hierA.primaryResource &&
          hierB.primaryResource &&
          hierB.nestedResource &&
          hierA.primaryResource.name === hierB.primaryResource.name &&
          (classA?.type === 'RESOURCE_READ' || classA?.type === 'COLLECTION_READ') &&
          epB.pathTemplate.startsWith(epA.pathTemplate) &&
          (classB?.type === 'NESTED_COLLECTION_READ' ||
            classB?.type === 'NESTED_RESOURCE_READ' ||
            (classB?.type !== 'ACTION' && hierB.nestedResource))
        ) {
          const parentParam = hierB.resourceParams.get(hierA.primaryResource.name);
          if (parentParam) {
            const parentHasParam = hierA.resourceParams.has(hierA.primaryResource.name);
            if (!parentHasParam) {
              // epA is a root collection (e.g. /users) without the required instance param,
              // so it is not the direct parent of /users/:userId/orders
              continue;
            }
          }

          // B has A as a parent resource!
          // e.g. A is /users/:userId, and B is /users/:userId/orders
          const relId = `rel:structural:${epA.id}->${epB.id}`;
          const evidence: EvidenceRecord[] = [
            {
              kind: 'PATH_HIERARCHY',
              weight: 0.45,
              description: `Path nesting: resource '${hierB.nestedResource.name}' in '${epB.pathTemplate}' is hierarchically nested under parent resource '${hierA.primaryResource.name}' in '${epA.pathTemplate}'`,
              details: {
                parentResource: hierA.primaryResource.name,
                nestedResource: hierB.nestedResource.name,
                parentPath: epA.pathTemplate,
                childPath: epB.pathTemplate,
              },
            },
          ];

          // If B has parameter matching A's resource
          if (parentParam) {
            evidence.push({
              kind: 'IDENTIFIER_NAME_MATCH',
              weight: 0.25,
              description: `Child endpoint path includes parent parameter ':${parentParam}'`,
              details: { parentParam },
            });
          }

          const confidence = computeRelationshipConfidence(evidence);
          if (confidence.score >= minConfidence) {
            const existing = this.relationships.get(relId);
            const status = existing ? existing.status : 'INFERRED';
            const relationship: ApiRelationship = {
              id: relId,
              sourceEndpointId: epA.id,
              targetEndpointId: epB.id,
              type: 'PARENT_CHILD',
              topology: 'PARENT_TO_CHILD_PATH',
              cardinality: 'UNKNOWN',
              status,
              confidence,
              evidence,
              discoveredAt: existing ? existing.discoveredAt : now,
              updatedAt: now,
            };
            newlyDiscovered.set(relId, relationship);
          }
        }

        // ---------------------------------------------------------------------
        // 2. Collection vs Resource Read Relationship (COLLECTION_INSTANCE)
        // ---------------------------------------------------------------------
        if (
          hierA.primaryResource &&
          hierB.primaryResource &&
          hierA.primaryResource.name === hierB.primaryResource.name &&
          !hierA.nestedResource &&
          !hierB.nestedResource
        ) {
          if (
            classA?.type === 'COLLECTION_READ' &&
            classB?.type === 'RESOURCE_READ'
          ) {
            const relId = `rel:collection:${epA.id}->${epB.id}`;
            const evidence: EvidenceRecord[] = [
              {
                kind: 'PATH_HIERARCHY',
                weight: 0.4,
                description: `Collection-to-resource hierarchy for resource '${hierA.primaryResource.name}'`,
                details: {
                  collectionPath: epA.pathTemplate,
                  detailPath: epB.pathTemplate,
                  resource: hierA.primaryResource.name,
                },
              },
            ];

            const confidence = computeRelationshipConfidence(evidence);
            if (confidence.score >= minConfidence) {
              const existing = this.relationships.get(relId);
              const status = existing ? existing.status : 'INFERRED';
              const relationship: ApiRelationship = {
                id: relId,
                sourceEndpointId: epA.id,
                targetEndpointId: epB.id,
                type: 'COLLECTION_INSTANCE',
                topology: 'COLLECTION_TO_INSTANCE',
                cardinality: 'UNKNOWN',
                status,
                confidence,
                evidence,
                discoveredAt: existing ? existing.discoveredAt : now,
                updatedAt: now,
              };
              newlyDiscovered.set(relId, relationship);
            }
          }
        }

        // ---------------------------------------------------------------------
        // 3. Action Dispatch Relationship (ACTION)
        // ---------------------------------------------------------------------
        if (
          hierA.primaryResource &&
          hierB.primaryResource &&
          hierA.primaryResource.name === hierB.primaryResource.name &&
          classA?.type === 'RESOURCE_READ' &&
          classB?.type === 'ACTION' &&
          epB.pathTemplate.startsWith(epA.pathTemplate)
        ) {
          const relId = `rel:action:${epA.id}->${epB.id}`;
          const evidence: EvidenceRecord[] = [
            {
              kind: 'PATH_HIERARCHY',
              weight: 0.5,
              description: `Action dispatch operation '${hierB.action ?? 'action'}' executed on resource '${hierA.primaryResource.name}'`,
              details: {
                resource: hierA.primaryResource.name,
                actionVerb: hierB.action,
                instancePath: epA.pathTemplate,
                actionPath: epB.pathTemplate,
              },
            },
          ];

          const parentParam = hierB.resourceParams.get(hierA.primaryResource.name);
          if (parentParam) {
            evidence.push({
              kind: 'IDENTIFIER_NAME_MATCH',
              weight: 0.25,
              description: `Action endpoint path includes instance parameter ':${parentParam}'`,
              details: { parentParam },
            });
          }

          const confidence = computeRelationshipConfidence(evidence);
          if (confidence.score >= minConfidence) {
            const existing = this.relationships.get(relId);
            const status = existing ? existing.status : 'INFERRED';
            const relationship: ApiRelationship = {
              id: relId,
              sourceEndpointId: epA.id,
              targetEndpointId: epB.id,
              type: 'ACTION',
              topology: 'ACTION_DISPATCH',
              cardinality: 'UNKNOWN',
              status,
              confidence,
              evidence,
              discoveredAt: existing ? existing.discoveredAt : now,
              updatedAt: now,
            };
            newlyDiscovered.set(relId, relationship);
          }
        }

        // ---------------------------------------------------------------------
        // 4. Identifier Reference Discovery (REFERENCES / Cross-Resource)
        // ---------------------------------------------------------------------
        if (
          hierA.primaryResource &&
          hierB.primaryResource &&
          hierA.primaryResource.name === hierB.primaryResource.name
        ) {
          // Operations within the same primary resource domain are governed by
          // structural hierarchy (PARENT_CHILD), collection-to-instance (COLLECTION_INSTANCE),
          // or action dispatch (ACTION). They do not create cross-resource REFERENCES.
          continue;
        }

        // Target of a foreign key reference must be a canonical instance read resource endpoint
        const isCanonicalTarget =
          classB?.type === 'RESOURCE_READ' ||
          classB?.type === 'NESTED_RESOURCE_READ';

        if (!isCanonicalTarget) {
          continue;
        }

        const seenMatches = new Set<string>();

        for (const idA of idsA) {
          for (const idB of idsB) {
            // Target identifier must be a primary key candidate of the target resource
            const isTargetPrimaryKey =
              idB.isPrimaryKeyCandidate === true ||
              idB.name.toLowerCase() === 'id' ||
              idB.name.toLowerCase() === 'uuid' ||
              (hierB.primaryResource &&
                (idB.name.toLowerCase() ===
                  `${hierB.primaryResource.name.toLowerCase()}id` ||
                  idB.name.toLowerCase() ===
                    `${hierB.primaryResource.name.toLowerCase()}uuid`)) ||
              idB.location === 'path_param';

            if (!isTargetPrimaryKey) {
              continue;
            }

            evaluatedIdentifierComparisons++;
            const matchKey = `${idA.propertyPath}->${idB.propertyPath}`;
            if (seenMatches.has(matchKey)) continue;

            const resA = hierA.primaryResource?.name;
            const resB = hierB.primaryResource?.name;

            const matchResult = matchIdentifierCandidates(
              idA,
              idB,
              resA,
              resB,
            );

            if (matchResult.isMatch) {
              seenMatches.add(matchKey);

              const evidence: EvidenceRecord[] = [...matchResult.evidence];

              // Check if structural hierarchy also supports this reference
              const isStructural =
                Boolean(hierB.nestedResource) &&
                hierA.primaryResource?.name === hierB.primaryResource?.name;

              if (isStructural) {
                evidence.push({
                  kind: 'PATH_HIERARCHY',
                  weight: 0.2,
                  description: `Path structure corroborates identifier reference from parent '${hierA.primaryResource?.name}' to child '${hierB.nestedResource?.name}'`,
                });
              }

              const confidence = computeRelationshipConfidence(evidence);

              if (confidence.score >= minConfidence) {
                const semantics = inferRelationshipSemantics({
                  isStructuralHierarchy: false,
                  hasIdentifierReference: true,
                  sourceClassification: classA?.type,
                  targetClassification: classB?.type,
                });

                // Stable relationship ID: one canonical edge per source foreign key property to target endpoint
                const relId = `rel:reference:${epA.id}->${epB.id}:${idA.propertyPath}`;
                const existingDiscovered = newlyDiscovered.get(relId);
                if (
                  existingDiscovered &&
                  existingDiscovered.confidence.score >= confidence.score
                ) {
                  continue;
                }

                const existingPersisted = this.relationships.get(relId);
                const status = existingPersisted ? existingPersisted.status : 'INFERRED';

                const relationship: ApiRelationship = {
                  id: relId,
                  sourceEndpointId: epA.id,
                  targetEndpointId: epB.id,
                  type: semantics.type,
                  topology: semantics.topology,
                  cardinality: semantics.cardinality,
                  status,
                  confidence,
                  evidence,
                  sourceProperty: idA.propertyPath,
                  targetProperty: idB.propertyPath,
                  metadata: {
                    sourceProperty: idA.propertyPath,
                    targetProperty: idB.propertyPath,
                    sourceName: idA.name,
                    targetName: idB.name,
                    sourceType: idA.type,
                    targetType: idB.type,
                    sourceLocation: idA.location,
                    targetLocation: idB.location,
                  },
                  discoveredAt: existingPersisted ? existingPersisted.discoveredAt : now,
                  updatedAt: now,
                };

                newlyDiscovered.set(relId, relationship);
              }
            }
          }
        }
      }
    }

    // Prune stale INFERRED relationships that are no longer supported by current observations,
    // while strictly preserving user CONFIRMED and REJECTED decisions.
    for (const [id, rel] of this.relationships.entries()) {
      if (rel.status === 'INFERRED' && !newlyDiscovered.has(id)) {
        this.relationships.delete(id);
      }
    }

    // Merge discovered relationships into store, keeping existing confirmed/rejected states
    for (const [id, rel] of newlyDiscovered.entries()) {
      const existing = this.relationships.get(id);
      if (existing) {
        this.relationships.set(id, {
          ...rel,
          status: existing.status, // preserve status
          discoveredAt: existing.discoveredAt,
        });
      } else {
        this.relationships.set(id, rel);
      }
    }

    const scoringTimeMs = performance.now() - scoringStartTime;
    const totalTimeMs = performance.now() - startTime;
    const totalPossiblePairs =
      endpointList.length * Math.max(0, endpointList.length - 1);
    const prunedPairs = Math.max(0, totalPossiblePairs - evaluatedPairs);

    const resultRelationships = this.getRelationships();

    this.lastMetrics = {
      totalEndpoints: endpointList.length,
      evaluatedPairs,
      prunedPairs,
      evaluatedIdentifierComparisons,
      discoveredRelationships: resultRelationships.length,
      extractionTimeMs,
      scoringTimeMs,
      totalTimeMs,
    };

    return {
      relationships: resultRelationships,
      metrics: this.lastMetrics,
    };
  }

  /**
   * Confirms an inferred relationship explicitly.
   */
  public confirmRelationship(id: string): ApiRelationship {
    const existing = this.relationships.get(id);
    if (!existing) {
      throw new Error(`Cannot confirm non-existent relationship: '${id}'`);
    }

    const updated: ApiRelationship = {
      ...existing,
      status: 'CONFIRMED',
      updatedAt: Date.now(),
    };
    this.relationships.set(id, updated);
    return updated;
  }

  /**
   * Rejects an inferred relationship explicitly.
   */
  public rejectRelationship(id: string): ApiRelationship {
    const existing = this.relationships.get(id);
    if (!existing) {
      throw new Error(`Cannot reject non-existent relationship: '${id}'`);
    }

    const updated: ApiRelationship = {
      ...existing,
      status: 'REJECTED',
      updatedAt: Date.now(),
    };
    this.relationships.set(id, updated);
    return updated;
  }

  /**
   * Retrieves all relationships sorted deterministically.
   */
  public getRelationships(): readonly ApiRelationship[] {
    return Array.from(this.relationships.values()).sort((a, b) => {
      // Sort by confidence score descending
      if (b.confidence.score !== a.confidence.score) {
        return b.confidence.score - a.confidence.score;
      }
      // Sort deterministically by id
      return a.id.localeCompare(b.id);
    });
  }

  /**
   * Retrieves a single relationship by id.
   */
  public getRelationship(id: string): ApiRelationship | undefined {
    return this.relationships.get(id);
  }

  /**
   * Retrieves all relationships involving a specific endpoint (either as source or target).
   */
  public getRelationshipsForEndpoint(
    endpointId: string,
  ): readonly ApiRelationship[] {
    return this.getRelationships().filter(
      (rel) =>
        rel.sourceEndpointId === endpointId ||
        rel.targetEndpointId === endpointId,
    );
  }

  /**
   * Clears all registered endpoints, schemas, and discovered relationships.
   */
  public clear(): void {
    this.endpoints.clear();
    this.schemas.clear();
    this.classifications.clear();
    this.relationships.clear();
  }
}

