import type {
  FieldMetadata,
  InferredArraySchema,
  InferredObjectSchema,
  InferredPrimitiveSchema,
  InferredSchema,
  InferredUnionSchema,
} from '@luxray/shared';
import type {
  OpenApiVersion,
  ReferenceObject,
  SchemaObject,
  SchemaType,
} from '../domain/openapi-types.js';
import { isSafeExampleValue } from './parameter-converter.js';

export interface SchemaRefResolver {
  getRefForSchema(schema: InferredSchema): string | undefined;
}

export interface SchemaConverterOptions {
  readonly openApiVersion?: OpenApiVersion;
  readonly includeExamples?: boolean;
  readonly refResolver?: SchemaRefResolver;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URI_REGEX = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
const IPV4_REGEX = /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/;

/**
 * Detects standard OpenAPI format string for string values based on observed samples.
 */
export function inferStringFormat(samples: readonly unknown[] = []): string | undefined {
  const strSamples = samples.filter((s): s is string => typeof s === 'string' && s.length > 0);
  if (strSamples.length === 0) return undefined;

  if (strSamples.every((s) => UUID_REGEX.test(s))) return 'uuid';
  if (strSamples.every((s) => ISO_DATETIME_REGEX.test(s))) return 'date-time';
  if (strSamples.every((s) => ISO_DATE_REGEX.test(s))) return 'date';
  if (strSamples.every((s) => EMAIL_REGEX.test(s))) return 'email';
  if (strSamples.every((s) => URI_REGEX.test(s))) return 'uri';
  if (strSamples.every((s) => IPV4_REGEX.test(s))) return 'ipv4';

  return undefined;
}

/**
 * Converts a primitive InferredPrimitiveSchema to OpenAPI SchemaObject.
 */
function convertPrimitiveSchema(
  schema: InferredPrimitiveSchema,
  options: SchemaConverterOptions,
): SchemaObject {
  const isOpenApi31 = options.openApiVersion !== '3.0.3';
  const isNullable = Boolean(schema.isNullable);

  if (schema.type === 'any') {
    return isNullable && !isOpenApi31 ? { nullable: true } : {};
  }

  if (schema.type === 'null') {
    if (isOpenApi31) {
      return { type: 'null' };
    }
    return { nullable: true };
  }

  const result: SchemaObject = {};
  const baseType = schema.type as SchemaType;

  if (isNullable) {
    if (isOpenApi31) {
      result.type = [baseType, 'null'];
    } else {
      result.type = baseType;
      result.nullable = true;
    }
  } else {
    result.type = baseType;
  }

  if (schema.type === 'string') {
    const format = inferStringFormat(schema.sampleValues);
    if (format) {
      result.format = format;
    }
  } else if (schema.type === 'integer') {
    const numbers = (schema.sampleValues ?? []).filter(
      (v: unknown): v is number => typeof v === 'number',
    );
    if (numbers.length > 0 && numbers.some((n: number) => n > 2147483647 || n < -2147483648)) {
      result.format = 'int64';
    } else if (numbers.length > 0) {
      result.format = 'int32';
    }
  }

  if (
    options.includeExamples !== false &&
    schema.sampleValues &&
    schema.sampleValues.length > 0 &&
    isSafeExampleValue(schema.sampleValues[0])
  ) {
    result.example = schema.sampleValues[0];
  }

  return result;
}

/**
 * Directly converts an InferredObjectSchema properties without attempting to resolve the root schema as a $ref.
 * Enables recursive and mutually recursive schema definitions in components.
 */
export function convertObjectSchemaDirect(
  schema: InferredObjectSchema,
  options: SchemaConverterOptions,
): SchemaObject {
  const isOpenApi31 = options.openApiVersion !== '3.0.3';
  const isNullable = Boolean(schema.isNullable);

  const result: SchemaObject = {};

  if (isNullable) {
    if (isOpenApi31) {
      result.type = ['object', 'null'];
    } else {
      result.type = 'object';
      result.nullable = true;
    }
  } else {
    result.type = 'object';
  }

  const properties: Record<string, SchemaObject | ReferenceObject> = {};
  const requiredFields: string[] = [];

  const fieldEntries = (Object.entries(schema.fields ?? {}) as [string, FieldMetadata][]).sort(
    ([a], [b]) => a.localeCompare(b),
  );

  for (const [fieldName, fieldMeta] of fieldEntries) {
    const fieldSchema =
      fieldMeta.isNullable && !fieldMeta.schema.isNullable
        ? ({ ...fieldMeta.schema, isNullable: true } as InferredSchema)
        : fieldMeta.schema;

    properties[fieldName] = convertSchema(fieldSchema, options);

    if (!fieldMeta.isOptional) {
      requiredFields.push(fieldName);
    }
  }

  result.properties = properties;
  if (requiredFields.length > 0) {
    result.required = requiredFields;
  }

  return result;
}

/**
 * Converts an InferredObjectSchema to OpenAPI SchemaObject or ReferenceObject.
 */
function convertObjectSchema(
  schema: InferredObjectSchema,
  options: SchemaConverterOptions,
): SchemaObject | ReferenceObject {
  // Check if ref resolver has an existing component reference for this schema
  if (options.refResolver) {
    const ref = options.refResolver.getRefForSchema(schema);
    if (ref) {
      return { $ref: ref };
    }
  }

  return convertObjectSchemaDirect(schema, options);
}

/**
 * Converts an InferredArraySchema to OpenAPI SchemaObject.
 */
function convertArraySchema(
  schema: InferredArraySchema,
  options: SchemaConverterOptions,
): SchemaObject {
  const isOpenApi31 = options.openApiVersion !== '3.0.3';
  const isNullable = Boolean(schema.isNullable);

  const result: SchemaObject = {};

  if (isNullable) {
    if (isOpenApi31) {
      result.type = ['array', 'null'];
    } else {
      result.type = 'array';
      result.nullable = true;
    }
  } else {
    result.type = 'array';
  }

  result.items = convertSchema(schema.itemSchema, options);

  return result;
}

/**
 * Converts an InferredUnionSchema to OpenAPI SchemaObject.
 * In OpenAPI 3.0.3, eliminates invalid { type: 'null' } variants in favor of nullable: true on anyOf.
 */
function convertUnionSchema(
  schema: InferredUnionSchema,
  options: SchemaConverterOptions,
): SchemaObject {
  const isOpenApi31 = options.openApiVersion !== '3.0.3';
  const isNullable = Boolean(schema.isNullable);

  if (!isOpenApi31) {
    let hasNullVariant = false;
    const nonNullVariants: (SchemaObject | ReferenceObject)[] = [];

    for (const v of schema.variants ?? []) {
      if (v.type === 'null') {
        hasNullVariant = true;
      } else {
        nonNullVariants.push(convertSchema(v, options));
      }
    }

    const shouldBeNullable = isNullable || hasNullVariant;
    if (shouldBeNullable) {
      return { anyOf: nonNullVariants, nullable: true };
    }
    return { anyOf: nonNullVariants };
  }

  const variants = (schema.variants ?? []).map((v: InferredSchema) =>
    convertSchema(v, options),
  );

  // If nullable in OpenAPI 3.1, ensure null type is present
  if (isNullable) {
    const hasNull = variants.some(
      (v: SchemaObject | ReferenceObject) =>
        'type' in v &&
        (v.type === 'null' || (Array.isArray(v.type) && v.type.includes('null'))),
    );
    if (!hasNull) {
      variants.push({ type: 'null' });
    }
    return { anyOf: variants };
  }

  return { anyOf: variants };
}

/**
 * Main conversion function: converts any InferredSchema to an OpenAPI SchemaObject or ReferenceObject.
 */
export function convertSchema(
  schema: InferredSchema,
  options: SchemaConverterOptions = {},
): SchemaObject | ReferenceObject {
  if (!schema) {
    return {};
  }

  switch (schema.type) {
    case 'string':
    case 'number':
    case 'integer':
    case 'boolean':
    case 'null':
    case 'any':
      return convertPrimitiveSchema(schema, options);

    case 'object':
      return convertObjectSchema(schema, options);

    case 'array':
      return convertArraySchema(schema, options);

    case 'union':
      return convertUnionSchema(schema, options);

    default:
      return {};
  }
}
