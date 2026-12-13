import { sha256Sync } from '../database/hash';
import type { Chapter } from '../types';
import type { AICandidate, DocumentVersion, MemoryProposal } from '../v2-types';
import type { MemoryCenterSnapshot } from './memory-service';

interface SummaryInput {
  projectId: string;
  versions: DocumentVersion[];
  chapters: Pick<Chapter, 'id' | 'currentVersionId' | 'content'>[];
  candidates: AICandidate[];
}
function emptyCounts() {
  return { discovered: 0, pending: 0, low: 0, review: 0, conflict: 0, unknown: 0,
    accepted: 0, rejected: 0, invalid: 0, proposalIds: new Set<string>() };
}

// These cues can only raise the review level. They never establish a fact.
const uncertain = /以为|以為|误以|误解|误认|错觉|听说|据说|猜测|怀疑|传闻|思い込|思ってい|と思った|勘違い|誤解|誤認|噂/;
function classify(row: MemoryProposal, quotes: string[], hasConflict: boolean) {
  if (hasConflict || row.conflictIds.length) return 'conflict';
  if (row.risk === 'medium' || row.risk === 'high' || row.risk === 'critical') return 'review';
  if (row.risk !== 'low') return 'unknown';
  if (row.proposedRecordType === 'character_knowledge' || quotes.some(q => uncertain.test(q))) return 'review';
  return 'low';
}

/** Count the persisted proposals once they exist, even when the parent is still partially accepted. */
export function memorySummary(input: SummaryInput, snapshot: Pick<MemoryCenterSnapshot, 'sources' | 'conflicts' | 'proposals'>) {
  const { projectId } = input;
  const chapters = new Map(input.chapters.map(c => [c.id, c]));
  const documents = new Map(input.versions.filter(v => v.projectId === projectId).map(v => [v.id, v]));
  const sources = new Map(snapshot.sources.filter(s => s.projectId === projectId).map(s => [s.id, s]));
  const conflicts = new Set(snapshot.conflicts.filter(c => c.projectId === projectId).map(c => c.proposalId));
  const versions = new Map<string, ReturnType<typeof emptyCounts>>();
  const lowRiskIds = new Set<string>();
  const classifications = new Map<string, 'low' | 'review' | 'conflict' | 'unknown' | 'invalid'>();
  const byCandidate = new Map<string, MemoryProposal[]>();
  const seen = new Set<string>();
  for (const row of snapshot.proposals) {
    if (row.projectId !== projectId || seen.has(row.id)) continue;
    seen.add(row.id);
    const group = byCandidate.get(row.candidateId) ?? [];
    group.push(row);
    byCandidate.set(row.candidateId, group);
  }
  const candidates = new Map(input.candidates.filter(c => c.projectId === projectId).map(c => [c.id, c]));
  for (const candidate of candidates.values()) {
    const manual = candidate.taskType === 'manual_memory_entry';
    if (candidate.targetType !== 'memory' || (!manual && candidate.taskType !== 'memory_extract')) continue;
    const v = candidate.baseVersionId && documents.get(candidate.baseVersionId);
    if (!v || (candidate.targetId && candidate.targetId !== v.id && candidate.targetId !== v.chapterId)) continue;
    const chapter = chapters.get(v.chapterId);
    if (!chapter) continue;
    const stale = candidate.status === 'stale' || candidate.status === 'invalid' || chapter.content !== v.content
      || (chapter.currentVersionId && chapter.currentVersionId !== v.id);
    const counts = versions.get(v.id) ?? emptyCounts();
    const rows = byCandidate.get(candidate.id) ?? [];
    if (!manual) versions.set(v.id, counts);
    if (!rows.length) {
      const payload = candidate.payload as { proposals?: unknown[] } | null;
      const size = Array.isArray(payload?.proposals) ? payload.proposals.length : 0;
      if (candidate.status === 'rejected') counts.rejected += size;
      else if (stale) counts.invalid += size;
      else if (candidate.status === 'pending') counts.discovered += size;
      continue;
    }
    for (const row of rows) {
      if (!manual) counts.proposalIds.add(row.id);
      if (row.status === 'accepted' || row.status === 'edited') { if (!manual) counts.accepted++; continue; }
      if (row.status === 'rejected') { if (!manual) counts.rejected++; continue; }
      const quotes: string[] = [];
      const valid = row.sourceIds.length && row.sourceIds.every(id => {
        const source = sources.get(id);
        if (!source || source.recordId !== row.id || source.chapterId !== v.chapterId || source.documentVersionId !== v.id) return false;
        const a = source.anchor;
        quotes.push(a.quote);
        return a.documentVersionId === v.id && a.chapterId === v.chapterId && a.startOffset >= 0 && a.endOffset <= v.content.length
          && a.quote.length > 0 && v.content.slice(a.startOffset, a.endOffset) === a.quote && sha256Sync(a.quote) === a.quoteHash;
      });
      if (stale || row.status !== 'pending' || row.validationErrors?.length || !valid) {
        if (!manual) counts.invalid++;
        classifications.set(row.id, 'invalid');
        continue;
      }
      const risk = classify(row, quotes, conflicts.has(row.id));
      classifications.set(row.id, risk);
      if (risk === 'low') lowRiskIds.add(row.id);
      if (!manual) { counts.pending++; counts[risk]++; }
    }
  }
  return { versions, lowRiskIds, classifications };
}
