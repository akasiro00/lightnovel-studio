import type { ContextItem, SourceExcerpt } from '../v2-types';

export type ReferenceRules = Record<string, 'pin' | 'omit'>;
const storageKey = (projectId: string) => `ln:references:${projectId}`;

export function referenceId(row: ContextItem | SourceExcerpt) {
  return 'documentVersionId' in row ? `excerpt:${row.documentVersionId}:${row.paragraphIndex}` : row.id;
}

export function loadRules(projectId: string): ReferenceRules {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(projectId)) ?? '{}');
    return Object.fromEntries(Object.entries(raw).filter(([key, value]) =>
      /^(state|event|thread|relationship|excerpt):.+/.test(key) && (value === 'pin' || value === 'omit'))) as ReferenceRules;
  } catch { return {}; }
}

export function saveRules(projectId: string, rules: ReferenceRules) {
  localStorage.setItem(storageKey(projectId), JSON.stringify(rules));
}

// Sort only the already disclosed candidates. A pin never fetches a record by ID.
export function prioritize<T extends ContextItem | SourceExcerpt>(eligible: T[], rules: ReferenceRules) {
  const rank = (row: T) => Number(rules[referenceId(row)] === 'pin');
  return [...eligible].sort((a, b) => rank(b) - rank(a));
}
