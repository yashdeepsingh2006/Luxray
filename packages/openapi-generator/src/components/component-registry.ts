import type { InferredObjectSchema, InferredSchema } from '@luxray/shared';
import type {
  ComponentsObject,
  OpenApiVersion,
  SchemaObject,
} from '../domain/openapi-types.js';
import {
  convertObjectSchemaDirect,
  type SchemaRefResolver,
} from '../converters/schema-converter.js';

export interface ComponentRegistryOptions {
  readonly openApiVersion?: OpenApiVersion;
  readonly includeExamples?: boolean;
}

/**
 * Computes a deterministic structural signature for an InferredSchema to detect identical shapes.
 * Handles recursive and mutually recursive schemas gracefully via visited set.
 */
export function computeSchemaFingerprint(
  schema: InferredSchema,
  visited: Set<InferredSchema> = new Set(),
): string {
  if (!schema) return 'empty';
  if (visited.has(schema)) return '[circular]';

  visited.add(schema);

  try {
    if (schema.type === 'object') {
      const fieldParts: string[] = [];
      const sortedKeys = Object.keys(schema.fields ?? {}).sort();
      for (const key of sortedKeys) {
        const field = schema.fields[key];
        if (!field) continue;
        const fieldSig = computeSchemaFingerprint(field.schema, visited);
        const opt = field.isOptional ? 'opt' : 'req';
        const nll = field.isNullable ? 'null' : 'notnull';
        fieldParts.push(`${key}:${opt}:${nll}:${fieldSig}`);
      }
      return `object{${fieldParts.join(';')}}`;
    }

    if (schema.type === 'array') {
      return `array[${computeSchemaFingerprint(schema.itemSchema, visited)}]`;
    }

    if (schema.type === 'union') {
      const varSigs = (schema.variants ?? [])
        .map((v) => computeSchemaFingerprint(v, visited))
        .sort()
        .join('|');
      return `union(${varSigs})`;
    }

    return `primitive(${schema.type}:${Boolean(schema.isNullable)})`;
  } finally {
    visited.delete(schema);
  }
}

/**
 * Manages OpenAPI components.schemas extraction, deduplication, and reference creation.
 * Preserves semantic distinction across entities (e.g. User vs Role with same shape).
 */
export class ComponentRegistry implements SchemaRefResolver {
  private readonly schemasByName = new Map<string, SchemaObject>();
  private readonly refBySchema = new Map<InferredSchema, string>();
  private readonly nameByEntityAndFingerprint = new Map<string, string>();
  private readonly options: ComponentRegistryOptions;

  constructor(options: ComponentRegistryOptions = {}) {
    this.options = options;
  }

  /**
   * Returns a reference path '#/components/schemas/{name}' if this schema has been registered as a component.
   */
  public getRefForSchema(schema: InferredSchema): string | undefined {
    if (!schema || schema.type !== 'object') {
      return undefined;
    }

    // Direct reference match
    const directRef = this.refBySchema.get(schema);
    if (directRef) {
      return directRef;
    }

    return undefined;
  }

  /**
   * Registers an object schema under a suggested base name.
   * Preserves semantic identity: only schemas with both the same suggested entity name
   * AND matching structural fingerprint share a component definition.
   */
  public registerComponent(
    suggestedName: string,
    schema: InferredObjectSchema,
  ): string {
    const fingerprint = computeSchemaFingerprint(schema);
    const entityKey = `${suggestedName}::${fingerprint}`;

    const existingName = this.nameByEntityAndFingerprint.get(entityKey);
    if (existingName) {
      this.refBySchema.set(schema, `#/components/schemas/${existingName}`);
      return existingName;
    }

    // Determine unique name
    let finalName = suggestedName.replace(/[^a-zA-Z0-9_]/g, '');
    if (!finalName) finalName = 'Schema';

    let counter = 1;
    let candidateName = finalName;
    while (this.schemasByName.has(candidateName)) {
      counter++;
      candidateName = `${finalName}_${counter}`;
    }
    finalName = candidateName;

    // Record mappings before converting so child recursive fields can find it
    this.nameByEntityAndFingerprint.set(entityKey, finalName);
    this.refBySchema.set(schema, `#/components/schemas/${finalName}`);

    // Convert schema properties directly (nested references resolve via this.getRefForSchema)
    const converted = convertObjectSchemaDirect(schema, {
      openApiVersion: this.options.openApiVersion,
      includeExamples: this.options.includeExamples,
      refResolver: this,
    });

    this.schemasByName.set(finalName, converted);

    return finalName;
  }

  /**
   * Returns all registered schema components as a record.
   */
  public getSchemas(): Record<string, SchemaObject> {
    const result: Record<string, SchemaObject> = {};
    for (const [name, schema] of this.schemasByName.entries()) {
      result[name] = schema;
    }
    return result;
  }

  /**
   * Total number of extracted schema components.
   */
  public get count(): number {
    return this.schemasByName.size;
  }

  /**
   * Builds the ComponentsObject containing schemas.
   */
  public toComponentsObject(): ComponentsObject | undefined {
    if (this.schemasByName.size === 0) {
      return undefined;
    }
    return {
      schemas: this.getSchemas(),
    };
  }
}
