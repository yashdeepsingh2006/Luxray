import type {
  EndpointTopologyType,
  EntityCardinality,
  EvidenceRecord,
  RelationshipConfidence,
  RelationshipConfidenceTier,
  RelationshipType,
} from '../domain/types.js';

export interface ScoreComputationResult {
  readonly confidence: RelationshipConfidence;
  readonly inferredType: RelationshipType;
}

/**
 * Extracts a stable evidence identity key to prevent duplicate evidence inflation
 * while ensuring distinct properties sharing descriptions are not collapsed.
 */
function getEvidenceIdentity(item: EvidenceRecord): string {
  const details = item.details as Record<string, unknown> | undefined;
  const src = details?.sourceProperty ? String(details.sourceProperty) : '';
  const tgt = details?.targetProperty ? String(details.targetProperty) : '';
  const desc = item.description ?? '';
  return `${item.kind}|${src}->${tgt}|${desc}`;
}

/**
 * Computes relationship confidence and assigns tier, reasons, and penalties.
 * Deduplicates evidence to ensure duplicate observations do not falsely inflate confidence.
 */
export function computeRelationshipConfidence(
  evidence: readonly EvidenceRecord[],
): RelationshipConfidence {
  // Deduplicate evidence records by stable identity
  const seen = new Set<string>();
  const uniqueEvidence: EvidenceRecord[] = [];
  for (const item of evidence) {
    const key = getEvidenceIdentity(item);
    if (!seen.has(key)) {
      seen.add(key);
      uniqueEvidence.push(item);
    }
  }

  let score = 0;
  const reasons: string[] = [];
  const penalties: string[] = [];

  for (const item of uniqueEvidence) {
    score += item.weight;
    if (item.weight > 0) {
      reasons.push(item.description);
    } else if (item.weight < 0) {
      penalties.push(item.description);
    }
  }

  // Multi-observation consistency bonus strictly requires >= 3 distinct signal kinds and no contradictions
  const positiveSignalKinds = new Set<string>();
  for (const item of uniqueEvidence) {
    if (item.weight > 0) {
      positiveSignalKinds.add(item.kind);
    }
  }

  if (positiveSignalKinds.size >= 3 && penalties.length === 0) {
    const multiObsBonus = 0.1;
    score += multiObsBonus;
    reasons.push(
      `Multiple distinct corroborating signal kinds observed (${positiveSignalKinds.size} distinct kinds)`,
    );
  }

  // Clamp score strictly between 0.0 and 1.0
  const clampedScore = Math.max(0, Math.min(1.0, Math.round(score * 1000) / 1000));

  let tier: RelationshipConfidenceTier = 'LOW';
  if (clampedScore >= 0.8) {
    tier = 'HIGH';
  } else if (clampedScore >= 0.5) {
    tier = 'MEDIUM';
  }

  return {
    score: clampedScore,
    tier,
    reasons,
    penalties,
  };
}

/**
 * Infers relationship type, endpoint topology, and entity cardinality.
 * Strictly separates endpoint routing topology from entity-level data model cardinality.
 */
export function inferRelationshipSemantics(options: {
  isStructuralHierarchy?: boolean;
  hasIdentifierReference?: boolean;
  isCollectionToInstance?: boolean;
  isActionDispatch?: boolean;
  sourceClassification?: string;
  targetClassification?: string;
  sourceIsParent?: boolean;
}): {
  type: RelationshipType;
  topology: EndpointTopologyType;
  cardinality: EntityCardinality;
} {
  const {
    isStructuralHierarchy,
    hasIdentifierReference,
    isCollectionToInstance,
    isActionDispatch,
    sourceClassification,
    targetClassification,
  } = options;

  // Case 1: Action dispatch (e.g. POST /users/:id/activate)
  if (isActionDispatch) {
    return {
      type: 'ACTION',
      topology: 'ACTION_DISPATCH',
      cardinality: 'UNKNOWN',
    };
  }

  // Case 2: Collection to instance relationship (e.g. GET /users -> GET /users/:id)
  if (isCollectionToInstance) {
    return {
      type: 'COLLECTION_INSTANCE',
      topology: 'COLLECTION_TO_INSTANCE',
      cardinality: 'UNKNOWN',
    };
  }

  // Case 3: Pure structural hierarchy (e.g. GET /users/:id -> GET /users/:id/orders)
  if (isStructuralHierarchy && !hasIdentifierReference) {
    return {
      type: 'PARENT_CHILD',
      topology: 'PARENT_TO_CHILD_PATH',
      cardinality: 'UNKNOWN',
    };
  }

  // Case 4: Cross-resource identifier reference
  if (hasIdentifierReference) {
    // If source is a collection referencing a target single resource detail (MANY_TO_ONE)
    if (
      (sourceClassification === 'COLLECTION_READ' ||
        sourceClassification === 'NESTED_COLLECTION_READ') &&
      targetClassification === 'RESOURCE_READ'
    ) {
      return {
        type: 'REFERENCES',
        topology: 'CROSS_RESOURCE_REFERENCE',
        cardinality: 'MANY_TO_ONE',
      };
    }

    // If source is a single resource referencing a target collection (ONE_TO_MANY)
    if (
      sourceClassification === 'RESOURCE_READ' &&
      (targetClassification === 'NESTED_COLLECTION_READ' ||
        targetClassification === 'COLLECTION_READ')
    ) {
      return {
        type: 'REFERENCES',
        topology: 'CROSS_RESOURCE_REFERENCE',
        cardinality: 'ONE_TO_MANY',
      };
    }

    // Generic cross-endpoint foreign key reference when uniqueness is unverified (e.g. detail to detail)
    return {
      type: 'REFERENCES',
      topology: 'CROSS_RESOURCE_REFERENCE',
      cardinality: 'UNKNOWN',
    };
  }

  if (isStructuralHierarchy) {
    return {
      type: 'PARENT_CHILD',
      topology: 'PARENT_TO_CHILD_PATH',
      cardinality: 'UNKNOWN',
    };
  }

  return {
    type: 'UNKNOWN',
    topology: 'CROSS_RESOURCE_REFERENCE',
    cardinality: 'UNKNOWN',
  };
}

/**
 * Infers relationship type and cardinality based on endpoint classifications and evidence.
 */
export function inferRelationshipType(options: {
  isStructuralHierarchy: boolean;
  hasIdentifierReference: boolean;
  sourceClassification?: string;
  targetClassification?: string;
  sourceIsParent?: boolean;
}): RelationshipType {
  return inferRelationshipSemantics(options).type;
}

