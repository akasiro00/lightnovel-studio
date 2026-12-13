import type { AICandidate, DocumentVersion } from '../v2-types';

export type ProvenanceKind =
  | 'author_manual'
  | 'accepted_candidate'
  | 'restored_version'
  | 'imported_unknown'
  | 'unknown_interval';

export interface VersionProvenanceEntry {
  versionId: string;
  revision: number;
  kind: ProvenanceKind;
  label: string;
  detail: string;
  verifiedCandidateId?: string;
  /** 严禁推算 AI 占比；仅记录是否可核对来源。 */
  verifiable: boolean;
}

/**
 * 基于已落库的 DocumentVersion 与 AICandidate 回放可核对来源链：
 * - 仅陈述可由数据库记录证明的事件（采纳候选、手动快照、恢复历史、导入）；
 * - 导入稿、自动检查点或缺乏对应候选记录的区间一律标为「未知」，绝不推定为纯手写或推算 AI 比例。
 */
export function buildVersionProvenanceChain(
  versions: readonly DocumentVersion[],
  candidates: readonly AICandidate[],
): VersionProvenanceEntry[] {
  const sorted = [...versions].sort((a, b) => a.revision - b.revision);
  const candidateById = new Map(candidates.map(c => [c.id, c]));

  return sorted.map(version => {
    if (version.reason === 'accepted_ai_draft') {
      const matched = version.sourceCandidateId ? candidateById.get(version.sourceCandidateId) : undefined;
      if (matched && matched.projectId === version.projectId && (matched.status === 'accepted' || matched.status === 'partially_accepted')) {
        return {
          versionId: version.id,
          revision: version.revision,
          kind: 'accepted_candidate',
          label: '已核对 · 候选采纳',
          detail: `来自已采纳候选 ${matched.id.slice(0, 8)}（${matched.taskType}），模型 ${matched.modelInfo?.model || '未记录'}`,
          verifiedCandidateId: matched.id,
          verifiable: true,
        };
      }
      return {
        versionId: version.id,
        revision: version.revision,
        kind: 'unknown_interval',
        label: '来源未知（候选记录缺失或来自复制导入）',
        detail: '无法核对原始候选记录，不推算 AI 占比，也不推定为纯手写。',
        verifiable: false,
      };
    }

    if (version.reason === 'manual_snapshot') {
      return {
        versionId: version.id,
        revision: version.revision,
        kind: 'author_manual',
        label: '作者手动快照',
        detail: '由作者主动保存的版本快照（仅证明快照动作，不推算此前编辑的 AI/手写比例）。',
        verifiable: true,
      };
    }

    if (version.reason === 'restore') {
      return {
        versionId: version.id,
        revision: version.revision,
        kind: 'restored_version',
        label: '历史版本恢复',
        detail: version.parentVersionId
          ? `基于父版本 ${version.parentVersionId.slice(0, 8)} 创建的新修订`
          : '由历史版本恢复创建的新修订',
        verifiable: true,
      };
    }

    if (version.reason === 'import') {
      return {
        versionId: version.id,
        revision: version.revision,
        kind: 'imported_unknown',
        label: '来源未知（外部导入或副本）',
        detail: '外部导入或复制作品的文本区间无法证明创作来源，标为未知。',
        verifiable: false,
      };
    }

    return {
      versionId: version.id,
      revision: version.revision,
      kind: 'unknown_interval',
      label: version.reason === 'before_ai_rewrite' ? '改写前基准（编辑来源未知）' : '自动检查点（来源未知）',
      detail: '自动保存区间未记录逐字来源，按规则标为未知，不推算 AI 比例。',
      verifiable: false,
    };
  });
}
