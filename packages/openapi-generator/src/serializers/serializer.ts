import type { OpenApiDocument } from '../domain/openapi-types.js';

/**
 * Serializes an OpenAPI document to formatted JSON.
 */
export function serializeToJson(doc: OpenApiDocument, indent = 2): string {
  return JSON.stringify(doc, null, indent);
}

/**
 * Escapes and quotes a YAML string scalar when necessary.
 */
function formatYamlString(str: string): string {
  if (str === '') return "''";

  // Check if string needs quotes in YAML plain scalar
  const needsQuotes =
    /(?::\s|:\t|:$)/.test(str) ||
    /\s#/.test(str) ||
    /[{}[\]&*?|<>=!%@`\n\r\t]/.test(str) ||
    str.startsWith(' ') ||
    str.endsWith(' ') ||
    str.startsWith('- ') ||
    str.startsWith('? ') ||
    str.startsWith(': ') ||
    str.startsWith('#') ||
    /^(true|false|null|yes|no|on|off)$/i.test(str) ||
    /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(str) ||
    /^0[xob]/i.test(str);

  if (!needsQuotes) {
    return str;
  }

  // Handle multiline strings
  if (str.includes('\n')) {
    // If double quote escaping is safe:
    return JSON.stringify(str);
  }

  // Use double quotes and escape backslashes and double quotes
  return JSON.stringify(str);
}

/**
 * Recursively formats a JavaScript value as YAML.
 */
function dumpYamlValue(value: unknown, depth: number, indentSize: number): string {
  const currentIndent = ' '.repeat(depth * indentSize);

  if (value === null || value === undefined) {
    return 'null';
  }

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value.toString() : 'null';
  }

  if (typeof value === 'string') {
    return formatYamlString(value);
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return '[]';
    }

    const lines: string[] = [];
    for (const item of value) {
      if (item === null || item === undefined || typeof item !== 'object') {
        lines.push(`${currentIndent}- ${dumpYamlValue(item, depth + 1, indentSize)}`);
      } else if (Array.isArray(item)) {
        lines.push(`${currentIndent}-`);
        lines.push(dumpYamlValue(item, depth + 1, indentSize));
      } else {
        // Object item in array
        const objLines = dumpYamlObject(item as Record<string, unknown>, depth + 1, indentSize, true);
        lines.push(objLines);
      }
    }
    return lines.join('\n');
  }

  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length === 0) {
      return '{}';
    }
    return dumpYamlObject(obj, depth, indentSize, false);
  }

  return formatYamlString(String(value));
}

/**
 * Dumps an object to YAML key-value lines.
 */
function dumpYamlObject(
  obj: Record<string, unknown>,
  depth: number,
  indentSize: number,
  firstLinePrefixedDash: boolean,
): string {
  const lines: string[] = [];
  const keys = Object.keys(obj);
  const currentIndent = ' '.repeat(depth * indentSize);
  const dashIndent = ' '.repeat(Math.max(0, (depth - 1) * indentSize));

  let isFirst = firstLinePrefixedDash;

  for (const key of keys) {
    const val = obj[key];
    const formattedKey = /^[a-zA-Z0-9_.-]+$/.test(key) ? key : formatYamlString(key);
    const prefix = isFirst ? `${dashIndent}- ` : currentIndent;
    isFirst = false;

    if (val === undefined) {
      continue;
    }

    if (val === null || typeof val !== 'object') {
      lines.push(`${prefix}${formattedKey}: ${dumpYamlValue(val, depth + 1, indentSize)}`);
    } else if (Array.isArray(val)) {
      if (val.length === 0) {
        lines.push(`${prefix}${formattedKey}: []`);
      } else {
        lines.push(`${prefix}${formattedKey}:`);
        lines.push(dumpYamlValue(val, depth + 1, indentSize));
      }
    } else {
      // Nested object
      const nestedKeys = Object.keys(val as Record<string, unknown>);
      if (nestedKeys.length === 0) {
        lines.push(`${prefix}${formattedKey}: {}`);
      } else {
        lines.push(`${prefix}${formattedKey}:`);
        lines.push(dumpYamlValue(val, depth + 1, indentSize));
      }
    }
  }

  return lines.join('\n');
}

/**
 * Standard top-level OpenAPI keys order for clean, conventional documents.
 */
const TOP_LEVEL_ORDER: (keyof OpenApiDocument)[] = [
  'openapi',
  'info',
  'jsonSchemaDialect',
  'servers',
  'tags',
  'paths',
  'components',
  'security',
  'externalDocs',
];

/**
 * Serializes an OpenAPI document to clean YAML without external runtime dependencies.
 */
export function serializeToYaml(doc: OpenApiDocument, indent = 2): string {
  // Sort top-level keys canonically
  const orderedDoc: Record<string, unknown> = {};

  const docRecord = doc as unknown as Record<string, unknown>;

  for (const key of TOP_LEVEL_ORDER) {
    if (key in doc && docRecord[key] !== undefined) {
      orderedDoc[key] = docRecord[key];
    }
  }

  // Add any remaining keys (e.g. x-luxray-* extensions)
  for (const [key, value] of Object.entries(doc)) {
    if (!(key in orderedDoc) && value !== undefined) {
      orderedDoc[key] = value;
    }
  }

  return dumpYamlObject(orderedDoc, 0, indent, false) + '\n';
}
