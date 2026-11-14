import type {
  ApiRelationship,
  EndpointAggregate,
  EndpointSchemaAggregate,
  InferredArraySchema,
  InferredObjectSchema,
  InferredResponseDefinition,
} from '@luxray/shared';
import { singularize } from '@luxray/normalization';
import { extractPathHierarchy } from '@luxray/relationship-discovery';
import type {
  ComponentsObject,
  InfoObject,
  OpenApiDocument,
  OpenApiVersion,
  OperationObject,
  ParameterObject,
  PathItemObject,
  PathsObject,
  ServerObject,
  TagObject,
} from '../domain/openapi-types.js';
import type {
  GenerationInput,
  GenerationMetrics,
  OpenApiGeneratorOptions,
} from '../domain/generator-types.js';
import {
  deriveOperationSummary,
  deriveResourceTag,
  generateOperationId,
  toOpenApiPath,
} from '../converters/path-converter.js';
import { convertEndpointParameters } from '../converters/parameter-converter.js';
import { convertRequestBody } from '../converters/request-converter.js';
import { convertResponses } from '../converters/response-converter.js';
import {
  convertRelationshipToLink,
  groupRelationshipsBySource,
} from '../converters/link-converter.js';
import { ComponentRegistry } from '../components/component-registry.js';
import { serializeToJson, serializeToYaml } from '../serializers/serializer.js';

/**
 * Capitalizes string.
 */
function capitalize(str: string): string {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

/**
 * Derives a clean PascalCase component schema name for an entity.
 */
function deriveEntityComponentName(
  pathTemplate: string,
  method: string,
  isRequest = false,
): string {
  const hierarchy = extractPathHierarchy(pathTemplate);
  const resource = hierarchy.nestedResource?.name ?? hierarchy.primaryResource?.name ?? 'Entity';
  const singular = capitalize(singularize(resource));

  if (isRequest) {
    const action = method.toUpperCase() === 'POST' ? 'Create' : 'Update';
    return `${action}${singular}Request`;
  }

  return singular;
}

/**
 * Core engine for generating OpenAPI 3.1 and 3.0 specification documents.
 */
export class OpenApiGenerator {
  private readonly options: OpenApiGeneratorOptions;
  private lastMetrics?: GenerationMetrics;

  constructor(options: OpenApiGeneratorOptions = {}) {
    this.options = {
      openApiVersion: options.openApiVersion ?? '3.1.0',
      includeExtensions: options.includeExtensions ?? true,
      generateLinks: options.generateLinks ?? true,
      minRelationshipConfidence: options.minRelationshipConfidence ?? 0.5,
      extractComponents: options.extractComponents ?? true,
      outputFormat: options.outputFormat ?? 'object',
      indent: options.indent ?? 2,
      ...options,
    };
  }

  /**
   * Generates a complete OpenAPI document object from endpoint and schema aggregates.
   */
  public generate(input: GenerationInput): OpenApiDocument {
    const startTime = Date.now();
    const version: OpenApiVersion = this.options.openApiVersion ?? '3.1.0';
    const isOpenApi31 = version !== '3.0.3';

    // Index schemas by endpointId
    const schemaMap = new Map<string, EndpointSchemaAggregate>();
    for (const schema of input.schemas ?? []) {
      schemaMap.set(schema.endpointId, schema);
    }

    // Index endpoint aggregates by identity id
    const endpointMap = new Map<string, EndpointAggregate>();
    for (const ep of input.endpoints) {
      endpointMap.set(ep.identity.id, ep);
    }

    // Set up component registry
    const componentRegistry = new ComponentRegistry({
      openApiVersion: version,
      includeExamples: true,
    });

    // Step 1: Pre-register components if enabled
    if (this.options.extractComponents !== false) {
      this.preRegisterComponents(input.endpoints, schemaMap, componentRegistry);
    }

    // Step 2: Build parameters and guaranteed-unique operation ID lookup
    const operationIdByEndpointId = new Map<string, string>();
    const parametersByEndpointId = new Map<string, ParameterObject[]>();
    const usedOperationIds = new Set<string>();

    for (const ep of input.endpoints) {
      const method = (ep.identity.method || 'GET').toUpperCase();
      const pathTemplate = ep.identity.pathname || '/';
      const baseOpId = this.options.operationIdGenerator
        ? this.options.operationIdGenerator(method, pathTemplate)
        : generateOperationId(method, pathTemplate);

      // Enforce strict OpenAPI requirement: operationId MUST be unique among all operations
      let opId = baseOpId;
      let counter = 1;
      while (usedOperationIds.has(opId)) {
        counter++;
        opId = `${baseOpId}_${counter}`;
      }
      usedOperationIds.add(opId);
      operationIdByEndpointId.set(ep.identity.id, opId);

      const params = convertEndpointParameters(ep, {
        includeExtensions: this.options.includeExtensions,
        includeExamples: true,
      });
      parametersByEndpointId.set(ep.identity.id, params);
    }

    // Step 3: Group relationships by source
    const relationshipsBySource = this.options.generateLinks !== false
      ? groupRelationshipsBySource(input.relationships ?? [])
      : new Map<string, ApiRelationship[]>();

    // Step 4: Group endpoints by OpenAPI path
    const endpointsByPath = new Map<string, EndpointAggregate[]>();
    for (const ep of input.endpoints) {
      const openApiPath = toOpenApiPath(ep.identity.pathname || '/');
      const list = endpointsByPath.get(openApiPath) ?? [];
      list.push(ep);
      endpointsByPath.set(openApiPath, list);
    }

    // Step 5: Build PathsObject
    const paths: PathsObject = {};
    const tagsSet = new Set<string>();
    let totalOperations = 0;
    let totalParameters = 0;
    let totalLinks = 0;

    const sortedPaths = Array.from(endpointsByPath.keys()).sort();

    for (const pathKey of sortedPaths) {
      const endpoints = endpointsByPath.get(pathKey)!;
      const pathItem: PathItemObject = {};

      for (const ep of endpoints) {
        const method = (ep.identity.method || 'GET').toLowerCase();
        const operationId = operationIdByEndpointId.get(ep.identity.id)!;
        const schemaAggregate = schemaMap.get(ep.identity.id);

        const tag = deriveResourceTag(ep.identity.pathname || '/');
        tagsSet.add(tag);

        const summary = deriveOperationSummary(method, ep.identity.pathname || '/');
        const parameters = parametersByEndpointId.get(ep.identity.id) ?? [];
        totalParameters += parameters.length;

        const requestBody = convertRequestBody(schemaAggregate, {
          method,
          openApiVersion: version,
          includeExtensions: this.options.includeExtensions,
          includeExamples: true,
          refResolver: this.options.extractComponents !== false ? componentRegistry : undefined,
        });

        const responses = convertResponses(schemaAggregate, ep, {
          openApiVersion: version,
          includeExtensions: this.options.includeExtensions,
          includeExamples: true,
          refResolver: this.options.extractComponents !== false ? componentRegistry : undefined,
        });

        // Discovered relationships handling
        const unsupportedRelationships: Record<string, unknown>[] = [];

        if (this.options.generateLinks !== false) {
          const outgoingRels = relationshipsBySource.get(ep.identity.id) ?? [];

          // Find source response schema for link expression verification
          const successDef =
            schemaAggregate?.responses?.[200]?.['application/json'] ??
            schemaAggregate?.responses?.[201]?.['application/json'] ??
            (schemaAggregate?.responses?.[200] ? Object.values(schemaAggregate.responses[200])[0] : undefined);
          const sourceResponseSchema = successDef?.schema;

          for (const rel of outgoingRels) {
            const targetOpId = operationIdByEndpointId.get(rel.targetEndpointId);
            const targetParams = parametersByEndpointId.get(rel.targetEndpointId);

            const linkResult = convertRelationshipToLink({
              relationship: rel,
              targetOperationId: targetOpId,
              targetParameters: targetParams,
              sourceResponseSchema,
              options: {
                minConfidence: this.options.minRelationshipConfidence,
                includeExtensions: this.options.includeExtensions,
              },
            });

            if (linkResult) {
              const successResponse = responses['200'] ?? responses['201'];
              if (successResponse && !('$ref' in successResponse)) {
                successResponse.links = successResponse.links ?? {};
                successResponse.links[linkResult.linkName] = linkResult.link;
                totalLinks++;
              }
            } else {
              // Retain unsupported relationships in extensions rather than discarding
              unsupportedRelationships.push({
                id: rel.id,
                type: rel.type,
                targetEndpointId: rel.targetEndpointId,
                confidence: rel.confidence?.score,
                status: rel.status,
                sourceProperty: rel.sourceProperty,
                targetProperty: rel.targetProperty,
              });
            }
          }
        }

        const operation: OperationObject = {
          tags: [tag],
          summary,
          operationId,
          responses,
        };

        if (parameters.length > 0) {
          operation.parameters = parameters;
        }

        if (requestBody) {
          operation.requestBody = requestBody;
        }

        if (this.options.includeExtensions !== false) {
          operation['x-luxray-endpoint-id'] = ep.identity.id;
          operation['x-luxray-observations'] = ep.observationCount;
          operation['x-luxray-first-observed'] = ep.firstObservedAt;
          operation['x-luxray-last-observed'] = ep.lastObservedAt;
          if (ep.latency?.avgMs !== undefined) {
            operation['x-luxray-latency-avg-ms'] = Math.round(ep.latency.avgMs * 100) / 100;
          }
          if (unsupportedRelationships.length > 0) {
            operation['x-luxray-relationships'] = unsupportedRelationships;
          }
        }

        (pathItem as Record<string, unknown>)[method] = operation;
        totalOperations++;
      }

      paths[pathKey] = pathItem;
    }

    // Step 6: Derive servers if not explicitly provided
    let servers: ServerObject[] | undefined = this.options.servers;
    if (!servers || servers.length === 0) {
      const origins = new Set<string>();
      for (const ep of input.endpoints) {
        if (ep.identity.origin && ep.identity.origin.startsWith('http')) {
          origins.add(ep.identity.origin);
        }
      }
      if (origins.size > 0) {
        servers = Array.from(origins).map((origin) => ({
          url: origin,
          description: 'Inferred API server origin',
        }));
      }
    }

    // Step 7: Build document info
    const info: InfoObject = {
      title: this.options.info?.title ?? 'Luxray Discovered API',
      version: this.options.info?.version ?? '1.0.0',
      description:
        this.options.info?.description ??
        'Automated OpenAPI specification reverse-engineered by Luxray Traffic Intelligence.',
      ...this.options.info,
    };

    // Step 8: Build tags
    const tags: TagObject[] = Array.from(tagsSet)
      .sort()
      .map((tag) => ({ name: tag }));

    // Step 9: Build components
    let components: ComponentsObject | undefined;
    if (this.options.extractComponents !== false) {
      components = componentRegistry.toComponentsObject();
    }

    // Construct final document
    const document: OpenApiDocument = {
      openapi: version,
      info,
      paths,
    };

    if (isOpenApi31) {
      document.jsonSchemaDialect = 'https://json-schema.org/draft/2020-12/schema';
    }

    if (servers && servers.length > 0) {
      document.servers = servers;
    }

    if (tags.length > 0) {
      document.tags = tags;
    }

    if (components) {
      document.components = components;
    }

    if (this.options.includeExtensions !== false) {
      document['x-luxray-generated-at'] = Date.now();
      document['x-luxray-generator-version'] = '0.1.0';
    }

    const duration = Date.now() - startTime;
    this.lastMetrics = {
      totalPaths: Object.keys(paths).length,
      totalOperations,
      totalParameters,
      totalSchemas: schemaMap.size,
      totalComponents: componentRegistry.count,
      totalLinks,
      generationTimeMs: duration,
    };

    return document;
  }

  /**
   * Generates document serialized as formatted JSON string.
   */
  public generateJson(input: GenerationInput, indent?: number): string {
    const doc = this.generate(input);
    return serializeToJson(doc, indent ?? this.options.indent ?? 2);
  }

  /**
   * Generates document serialized as clean YAML string.
   */
  public generateYaml(input: GenerationInput, indent?: number): string {
    const doc = this.generate(input);
    return serializeToYaml(doc, indent ?? this.options.indent ?? 2);
  }

  /**
   * Returns generation metrics from the most recent run.
   */
  public getMetrics(): GenerationMetrics | undefined {
    return this.lastMetrics;
  }

  /**
   * Inspects endpoints and schemas to register entity schemas in the component registry.
   */
  private preRegisterComponents(
    endpoints: readonly EndpointAggregate[],
    schemaMap: Map<string, EndpointSchemaAggregate>,
    registry: ComponentRegistry,
  ): void {
    for (const ep of endpoints) {
      const schemaAggregate = schemaMap.get(ep.identity.id);
      if (!schemaAggregate) continue;

      const path = ep.identity.pathname || '/';
      const method = (ep.identity.method || 'GET').toUpperCase();

      // Check responses (especially 200/201)
      const resDefinitions = (schemaAggregate.responses?.[200] ?? schemaAggregate.responses?.[201]) as
        | Record<string, InferredResponseDefinition>
        | undefined;
      if (resDefinitions) {
        for (const def of Object.values(resDefinitions)) {
          if (!def.schema) continue;

          if (def.schema.type === 'object') {
            const componentName = deriveEntityComponentName(path, method, false);
            registry.registerComponent(componentName, def.schema as InferredObjectSchema);
          } else if (def.schema.type === 'array') {
            const itemSchema = (def.schema as InferredArraySchema).itemSchema;
            if (itemSchema && itemSchema.type === 'object') {
              const componentName = deriveEntityComponentName(path, method, false);
              registry.registerComponent(componentName, itemSchema as InferredObjectSchema);
            }
          }
        }
      }

      // Check request body for POST/PUT/PATCH
      if (['POST', 'PUT', 'PATCH'].includes(method)) {
        const req = schemaAggregate.request;
        if (req && req.schema && req.schema.type === 'object') {
          const reqName = deriveEntityComponentName(path, method, true);
          registry.registerComponent(reqName, req.schema as InferredObjectSchema);
        }
      }
    }
  }
}
