/**
 * Basic, robust English noun singularization for parameter naming.
 * Covers regular plurals, -ies, -es, and irregular common nouns.
 */

const IRREGULAR_PLURALS: Record<string, string> = {
  people: 'person',
  children: 'child',
  men: 'man',
  women: 'woman',
  data: 'data',
  media: 'medium',
  criteria: 'criterion',
  indices: 'index',
};

const UNCOUNTABLE_OR_SINGULAR_S: Set<string> = new Set([
  'status',
  'news',
  'series',
  'species',
  'analytics',
  'metrics',
  'address',
  'process',
  'access',
  'business',
  'class',
  'pass',
]);

/**
 * Returns the singular form of an English noun.
 */
export function singularize(word: string): string {
  const lower = word.toLowerCase().trim();

  if (lower.length <= 2) {
    return word;
  }

  // Check irregulars
  const irregular = IRREGULAR_PLURALS[lower];
  if (irregular) {
    return irregular;
  }

  // Words that end in s but are already singular
  if (UNCOUNTABLE_OR_SINGULAR_S.has(lower)) {
    return word;
  }

  // -ies -> -y (e.g. categories -> category, companies -> company)
  if (lower.endsWith('ies') && lower.length > 4) {
    return word.slice(0, -3) + 'y';
  }

  // -ses, -shes, -ches, -xes, -zes -> strip -es (e.g. statuses -> status, boxes -> box, watches -> watch)
  if (/(sses|shes|ches|xes|zes|ses)$/i.test(lower)) {
    return word.slice(0, -2);
  }

  // standard -s plural (e.g. users -> user, products -> product)
  if (lower.endsWith('s') && !lower.endsWith('ss')) {
    return word.slice(0, -1);
  }

  return word;
}
