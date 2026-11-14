import type { ApiRelationship, InferredSchema } from '@luxray/shared';
import type { LinkObject, ParameterObject } from '../domain/openapi-types.js';

export interface LinkConverterOptions {
  /** Minimum confidence score required to generate Link Object (default: 0.5) */
  readonly minConfidence?: number;
  /** Whether only CONFIRMED relationships can generate Link Objects (default: false) */
  readonly onlyConfirmed?: boolean;
  /** Whether to output Luxray analytical extensions (x-luxray-*) (default: true) */
  readonly includeExtensions?: boolean;
}

export interface LinkValidationContext {
  readonly relationship: ApiRelationship;
  readonly targetOperationId?: string;
  readonly targetParameters?: readonly ParameterObject[];
  readonly targetParamName?: string;
  readonly sourceResponseSchema?: InferredSchema;
  readonly options?: LinkConverterOptions;
}

export interface ConvertedLinkResult {
  readonly linkName: string;
  readonly link: LinkObject;
}

/**
 * Builds a deterministic, valid link name for OpenAPI links map.
 */
export function generateLinkName(
  targetOperationId: string,
  sourceProperty?: string,
): string {
  const cleanOp = targetOperationId.replace(/[^a-zA-Z0-9]/g, '');
  const capitalizedOp = cleanOp.charAt(0).toUpperCase() + cleanOp.slice(1);
  if (sourceProperty) {
    const cleanProp = sourceProperty.replace(/[^a-zA-Z0-9]/g, '');
    const capitalizedProp = cleanProp.charAt(0).toUpperCase() + cleanProp.slice(1);
    return `${capitalizedOp}By${capitalizedProp}`;
  }
  return capitalizedOp;
}

/**
 * Validates and converts an ApiRelationship into an OpenAPI LinkObject.
 * Supports both context object signature and legacy positional parameters.
 */
export function convertRelationshipToLink(
  contextOrRel: LinkValidationContext | ApiRelationship,
  targetOperationId?: string,
  targetParamName?: string,
  options?: LinkConverterOptions,
): ConvertedLinkResult | undefined {
  let ctx: LinkValidationContext;

  if ('relationship' in contextOrRel) {
    ctx = contextOrRel;
  } else {
    ctx = {
      relationship: contextOrRel,
      targetOperationId,
      targetParamName,
      options,
    };
  }

  const { relationship, sourceResponseSchema } = ctx;
  const targetOpId = ctx.targetOperationId;
  const opts = ctx.options ?? {};

  // 1. Target operation must exist
  if (!targetOpId) {
    return undefined;
  }

  // 2. Reject explicitly rejected relationships
  if (relationship.status === 'REJECTED') {
    return undefined;
  }

  // 3. Check confirmation constraint if enabled
  if (opts.onlyConfirmed && relationship.status !== 'CONFIRMED') {
    return undefined;
  }

  // 4. Check confidence threshold and evidence presence
  const minConfidence = opts.minConfidence ?? 0.5;
  if (!relationship.confidence || relationship.confidence.score < minConfidence) {
    return undefined;
  }

  const hasEvidence =
    (relationship.evidence && relationship.evidence.length > 0) ||
    (relationship.confidence?.reasons && relationship.confidence.reasons.length > 0);

  if (!hasEvidence) {
    return undefined;
  }

  // 5. Collection Safety: Collection responses (root array) must NOT generate misleading
  // links to arbitrary collection elements ($response.body#/items/0/id)
  if (sourceResponseSchema && sourceResponseSchema.type === 'array') {
    return undefined;
  }

  const sourceProp = relationship.sourceProperty;

  // 6. Runtime expression resolution: If source schema is known, verify sourceProperty actually exists
  if (sourceResponseSchema && sourceResponseSchema.type === 'object' && sourceProp) {
    const fields = sourceResponseSchema.fields ?? {};
    if (!fields[sourceProp]) {
      return undefined;
    }
  }

  // 7. Target parameter matching: Target parameter must actually exist in the target operation
  let resolvedTargetParam = ctx.targetParamName || relationship.targetProperty;

  if (ctx.targetParameters && ctx.targetParameters.length > 0) {
    const paramNames = ctx.targetParameters.map((p) => p.name);

    if (resolvedTargetParam && !paramNames.includes(resolvedTargetParam)) {
      const matched = paramNames.find(
        (p) =>
          p === sourceProp ||
          p === 'id' ||
          (sourceProp && p.toLowerCase().includes(sourceProp.toLowerCase())),
      );
      if (matched) {
        resolvedTargetParam = matched;
      } else {
        return undefined;
      }
    } else if (!resolvedTargetParam) {
      const pathParam = ctx.targetParameters.find((p) => p.in === 'path');
      if (pathParam) {
        resolvedTargetParam = pathParam.name;
      }
    }
  }

  const parameters: Record<string, string> = {};
  if (sourceProp && resolvedTargetParam) {
    parameters[resolvedTargetParam] = `$response.body#/${sourceProp}`;
  }

  const link: LinkObject = {
    operationId: targetOpId,
    description: `Discovered API relationship (${relationship.type}) with ${Math.round(
      (relationship.confidence?.score ?? 0) * 100,
    )}% confidence`,
  };

  if (Object.keys(parameters).length > 0) {
    link.parameters = parameters;
  }

  if (opts.includeExtensions !== false) {
    const extObj = link as Record<string, unknown>;
    extObj['x-luxray-relationship-id'] = relationship.id;
    extObj['x-luxray-type'] = relationship.type;
    if (relationship.topology) extObj['x-luxray-topology'] = relationship.topology;
    if (relationship.cardinality) extObj['x-luxray-cardinality'] = relationship.cardinality;
    if (relationship.confidence) extObj['x-luxray-confidence'] = relationship.confidence.score;
  }

  const linkName = generateLinkName(targetOpId, sourceProp);

  return { linkName, link };
}

/**
 * Groups discovered relationships by source endpoint ID.
 */
export function groupRelationshipsBySource(
  relationships: readonly ApiRelationship[] = [],
): Map<string, ApiRelationship[]> {
  const map = new Map<string, ApiRelationship[]>();
  for (const rel of relationships) {
    if (!rel.sourceEndpointId) continue;
    const list = map.get(rel.sourceEndpointId) ?? [];
    list.push(rel);
    map.set(rel.sourceEndpointId, list);
  }
  return map;
}
