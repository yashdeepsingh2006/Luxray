import type { EvidenceRecord } from '../domain/types.js';
import type { IdentifierCandidate } from '../domain/types.js';

export interface IdentifierMatchResult {
  readonly isMatch: boolean;
  readonly score: number;
  readonly evidence: readonly EvidenceRecord[];
  readonly sourceCandidate: IdentifierCandidate;
  readonly targetCandidate: IdentifierCandidate;
  readonly contradictionDetected: boolean;
}

/**
 * Checks whether two identifier names match by exact, canonical, or resource-prefixed heuristics.
 */
export function matchIdentifierNames(
  nameA: string,
  nameB: string,
  resourceA?: string,
  resourceB?: string,
): { isMatch: boolean; kind: 'exact' | 'canonical' | 'resource_prefixed' | 'none' } {
  const canonA = nameA.toLowerCase().replace(/[^a-z0-9]/g, '');
  const canonB = nameB.toLowerCase().replace(/[^a-z0-9]/g, '');

  // If both are simply generic "id", "uuid", or "pk", but belong to two different resources,
  // they are independent primary keys of different entities, not a reference relationship.
  if (
    (canonA === 'id' || canonA === 'uuid' || canonA === 'pk') &&
    (canonB === 'id' || canonB === 'uuid' || canonB === 'pk')
  ) {
    if (resourceA && resourceB && resourceA.toLowerCase() !== resourceB.toLowerCase()) {
      return { isMatch: false, kind: 'none' };
    }
    return { isMatch: true, kind: 'exact' };
  }

  if (nameA === nameB) {
    return { isMatch: true, kind: 'exact' };
  }

  if (canonA === canonB) {
    return { isMatch: true, kind: 'canonical' };
  }

  // Check resource prefix:
  // Case 1: Source A is resourceA, with id='id', matching foreign key 'resourceAId' on Target B
  if (resourceA) {
    const resA = resourceA.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (canonA === 'id' && (canonB === `${resA}id` || canonB === `${resA}uuid`)) {
      return { isMatch: true, kind: 'resource_prefixed' };
    }
  }

  // Case 2: Target B is resourceB, with id='id', matching foreign key 'resourceBId' on Source A
  if (resourceB) {
    const resB = resourceB.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (canonB === 'id' && (canonA === `${resB}id` || canonA === `${resB}uuid`)) {
      return { isMatch: true, kind: 'resource_prefixed' };
    }
  }

  return { isMatch: false, kind: 'none' };
}

/**
 * Evaluates type compatibility between two identifier candidates.
 */
export function evaluateTypeCompatibility(
  typeA: string,
  typeB: string,
): { compatible: boolean; contradiction: boolean } {
  if (typeA === 'unknown' || typeB === 'unknown') {
    return { compatible: true, contradiction: false };
  }

  if (typeA === typeB) {
    return { compatible: true, contradiction: false };
  }

  if (
    (typeA === 'number' && typeB === 'integer') ||
    (typeA === 'integer' && typeB === 'number')
  ) {
    return { compatible: true, contradiction: false };
  }

  // If one is string and the other is integer/number, check if string could be numeric id
  // In HTTP REST APIs, path params are often strings while JSON payloads use numbers.
  // This is weakly compatible rather than a strict contradiction, unless sample values clash.
  if (
    (typeA === 'string' && (typeB === 'number' || typeB === 'integer')) ||
    (typeB === 'string' && (typeA === 'number' || typeA === 'integer'))
  ) {
    return { compatible: true, contradiction: false };
  }

  // Contradiction: incompatible scalar types
  return { compatible: false, contradiction: true };
}

function extractComparisonItems(
  input:
    | {
        readonly sampleFingerprints?: readonly string[];
        readonly sampleValues?: readonly (string | number)[];
      }
    | readonly (string | number)[],
): readonly string[] {
  // If raw array is passed directly (e.g. testing the mathematical set logic), compare those
  if (Array.isArray(input)) {
    return (input as readonly (string | number)[]).map(String);
  }

  const obj = input as {
    readonly sampleFingerprints?: readonly string[];
    readonly sampleValues?: readonly (string | number)[];
  };

  // For identifier candidates, strictly require keyed HMAC fingerprints.
  // Never silently fall back to plaintext comparisons when unconfigured.
  if (obj.sampleFingerprints && obj.sampleFingerprints.length > 0) {
    return obj.sampleFingerprints;
  }

  return [];
}

/**
 * Calculates sample value overlap between two candidate identifiers using privacy-preserving fingerprints.
 * Accepts either identifier candidate objects or raw sample arrays.
 */
export function calculateSampleOverlap(
  candidateA:
    | {
        readonly sampleFingerprints?: readonly string[];
        readonly sampleValues?: readonly (string | number)[];
      }
    | readonly (string | number)[],
  candidateB:
    | {
        readonly sampleFingerprints?: readonly string[];
        readonly sampleValues?: readonly (string | number)[];
      }
    | readonly (string | number)[],
): {
  overlapRatio: number;
  intersectionCount: number;
  sampleAStats: number;
  sampleBStats: number;
  sharedFingerprints: readonly string[];
  sharedSamples?: readonly string[];
} {
  const itemsA = extractComparisonItems(candidateA);
  const itemsB = extractComparisonItems(candidateB);

  if (itemsA.length === 0 || itemsB.length === 0) {
    return {
      overlapRatio: 0,
      intersectionCount: 0,
      sampleAStats: itemsA.length,
      sampleBStats: itemsB.length,
      sharedFingerprints: [],
    };
  }

  const setA = new Set(itemsA);
  const setB = new Set(itemsB);

  const intersection: string[] = [];
  for (const item of setA) {
    if (setB.has(item)) {
      intersection.push(item);
    }
  }

  const minSetSize = Math.min(setA.size, setB.size);
  const overlapRatio = minSetSize > 0 ? intersection.length / minSetSize : 0;

  return {
    overlapRatio,
    intersectionCount: intersection.length,
    sampleAStats: setA.size,
    sampleBStats: setB.size,
    sharedFingerprints: intersection.slice(0, 10),
    sharedSamples: intersection.slice(0, 10),
  };
}

/**
 * Compares two identifier candidates and produces match evidence and score.
 */
export function matchIdentifierCandidates(
  source: IdentifierCandidate,
  target: IdentifierCandidate,
  sourceResource?: string,
  targetResource?: string,
): IdentifierMatchResult {
  const evidence: EvidenceRecord[] = [];
  let score = 0;
  let contradictionDetected = false;

  // If both candidates are generic "id" or "uuid" on different resources,
  // they are independent primary keys (e.g. user.id vs order.id).
  // They must not match, even if numerical sample values happen to overlap.
  const isBothGenericIdOnDifferentResources =
    Boolean(sourceResource) &&
    Boolean(targetResource) &&
    sourceResource?.toLowerCase() !== targetResource?.toLowerCase() &&
    (source.name.toLowerCase() === 'id' || source.name.toLowerCase() === 'uuid') &&
    (target.name.toLowerCase() === 'id' || target.name.toLowerCase() === 'uuid');

  if (isBothGenericIdOnDifferentResources) {
    return {
      isMatch: false,
      score: 0,
      evidence: [],
      sourceCandidate: source,
      targetCandidate: target,
      contradictionDetected: false,
    };
  }

  // 1. Name Match
  const nameMatch = matchIdentifierNames(
    source.name,
    target.name,
    sourceResource,
    targetResource,
  );

  if (nameMatch.isMatch) {
    let weight = 0.25;
    if (nameMatch.kind === 'exact') {
      weight = 0.3;
    } else if (nameMatch.kind === 'resource_prefixed') {
      weight = 0.35;
    }
    score += weight;
    evidence.push({
      kind: 'IDENTIFIER_NAME_MATCH',
      weight,
      description: `Identifier name match between '${source.propertyPath}' and '${target.propertyPath}' (${nameMatch.kind})`,
      details: {
        sourceProperty: source.propertyPath,
        targetProperty: target.propertyPath,
        sourceName: source.name,
        targetName: target.name,
        matchKind: nameMatch.kind,
      },
    });
  } else {
    // If names don't match at all, they might still be related if sample values overlap strongly,
    // but without name match or sample overlap, it's not a match.
  }

  // 2. Type Compatibility
  const typeComp = evaluateTypeCompatibility(source.type, target.type);
  if (typeComp.contradiction) {
    contradictionDetected = true;
    score -= 0.5;
    evidence.push({
      kind: 'CONTRADICTION',
      weight: -0.5,
      description: `Type incompatibility between '${source.propertyPath}' (${source.type}) and '${target.propertyPath}' (${target.type})`,
      details: {
        sourceType: source.type,
        targetType: target.type,
      },
    });
  } else if (nameMatch.isMatch && typeComp.compatible) {
    const typeWeight = 0.15;
    score += typeWeight;
    evidence.push({
      kind: 'SCHEMA_TYPE_MATCH',
      weight: typeWeight,
      description: `Compatible schema types: source '${source.type}', target '${target.type}'`,
      details: {
        sourceType: source.type,
        targetType: target.type,
      },
    });
  }

  // 3. Sample Value Overlap
  const overlap = calculateSampleOverlap(source, target);

  if (overlap.intersectionCount > 0) {
    const overlapWeight = Math.min(0.35, 0.15 + overlap.overlapRatio * 0.2);
    score += overlapWeight;
    evidence.push({
      kind: 'SAMPLE_VALUE_OVERLAP',
      weight: overlapWeight,
      description: `Observed ${overlap.intersectionCount} overlapping sample identifier values via keyed HMAC-SHA-256`,
      details: {
        intersectionCount: overlap.intersectionCount,
        overlapRatio: overlap.overlapRatio,
      },
    });
  }

  // Final match determination
  // Must have name match or sample value overlap, and overall positive score
  const isMatch = (nameMatch.isMatch || overlap.intersectionCount > 0) && score > 0.2;

  return {
    isMatch,
    score: Math.max(0, Math.min(1.0, score)),
    evidence,
    sourceCandidate: source,
    targetCandidate: target,
    contradictionDetected,
  };
}
