import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowRight, Check, Code2, Database, ExternalLink, Layers, Loader2, Pencil, Plus, RefreshCw, Search, ShieldAlert, Sparkles, X,
} from 'lucide-react';
import { candidateService } from '../services/candidate-service';
import { memorySummary } from '../services/memory-summary';
import type { AICandidate, DocumentVersion, EntityType, MemoryProposal, PlotThread, ProposedRecordType, SourceExcerpt, StoryEntity, StoryTime } from '../v2-types';
import { memoryService, type AuditFindingInput, type KnowledgeAtTimeResult, type MemoryCenterSnapshot } from '../services/memory-service';
import { retrievalService } from '../services/retrieval-service';
import { useProjectSession, withSavedProject } from '../store/ProjectStoreContext';
import SourceViewer from './SourceViewer';
import { useAIActivity } from './AIActivity';
import { usePresetDisplay } from './PresetDisplay';
import { taskRunner } from '../services/task-runner';
import ModuleModelPicker from './ModuleModelPicker';
import MemoryTimelineViews, { type MemoryContentTab } from './MemoryTimelineViews';
import MemorySearchPanel from './MemorySearchPanel';
import type { ThreadReconcileApplyPayload } from './ThreadReconcileModal';
import { buildChronologyContext } from '../utils/memory-organizer';
import { getWritingMode, unitLabels } from '../utils/writing-mode';
import {
  RECORD_TYPE_LABELS,
  buildManualProposalPayload,
  createDefaultManualForm,
  formatProposalSummary,
  formatVersionOptionLabel,
  type ManualFormState,
} from '../utils/memory-form';

const BatchMemoryExtractModal = lazy(() => import('./BatchMemoryExtractModal'));
const ThreadReconcileModal = lazy(() => import('./ThreadReconcileModal'));

type Tab = MemoryContentTab | 'search' | 'proposals';

export interface MemoryCenterProps {
  projectId: string;
  initialTab?: Tab;
  onNavigateSource?: (source: SourceExcerpt) => void;
  onNavigateCandidates?: () => void;
}

const TAB_LABELS: Record<Tab, string> = {
  entities: '实体', facts: '正典事实', events: '事件', states: '人物状态', knowledge: '认知',
  relationships: '关系', threads: '伏笔', search: '搜索', proposals: '候选审核',
};

const MANUAL_TEMPLATES: Record<ProposedRecordType, unknown> = {
  canon_fact: { subjectEntityId: '', predicate: '', objectValue: '', importance: 'normal' },
  story_event: { title: '', summary: '', storyTime: { timelineId: 'main', order: 0 }, participantEntityIds: [] },
  character_state: { characterEntityId: '', storyTime: { timelineId: 'main', order: 0 }, currentGoals: [], inventoryEntityIds: [] },
  character_knowledge: { characterEntityId: '', targetFactId: '', knowledgeStatus: 'confirmed', acquiredAtStoryTime: { timelineId: 'main', order: 0 }, learnedFromEntityIds: [], confidence: 1 },
  relationship: { fromEntityId: '', toEntityId: '', relationType: '', currentStatus: 'active' },
  plot_thread: { type: 'foreshadowing', title: '', description: '', introducedAt: { timelineId: 'main', order: 0 }, status: 'open', payoffSourceIds: [] },
};

const emptySnapshot: MemoryCenterSnapshot = {
  entities: [], facts: [], events: [], states: [], knowledge: [], relationships: [], relationshipEvents: [], threads: [],
  proposals: [], conflicts: [], sources: [],
};

function JsonBlock({ value }: { value: unknown }) {
  return <pre className="text-xs leading-5 whitespace-pre-wrap text-stone-600 font-mono">{JSON.stringify(value, null, 2)}</pre>;
}

export default function MemoryCenter({
  projectId, initialTab = 'entities', onNavigateSource, onNavigateCandidates,
}: MemoryCenterProps) {
  const { label } = usePresetDisplay();
  const recordLabel = (type: ProposedRecordType) => label(RECORD_TYPE_LABELS[type], {
    canon_fact: '確定事項', story_event: '出来事', character_state: '人物の状態', character_knowledge: '人物の認識', relationship: '人物関係', plot_thread: '伏線',
  }[type]);
  const session = useProjectSession();
  const activity = useAIActivity();
  const [candidates, setCandidates] = useState<AICandidate[]>([]);
  const [versionOnly, setVersionOnly] = useState(false);
  const [snapshot, setSnapshot] = useState(emptySnapshot);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [proposalStatusFilter, setProposalStatusFilter] = useState<'pending' | 'all' | 'accepted' | 'rejected' | 'invalid'>('pending');
  const [proposalTypeFilter, setProposalTypeFilter] = useState<'all' | ProposedRecordType>('all');
  const [proposalVisibleLimit, setProposalVisibleLimit] = useState(50);
  const [bulkProgress, setBulkProgress] = useState<{ action: 'accept' | 'reject'; completed: number; total: number } | null>(null);
  const selectAllLowRiskRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<MemoryProposal>();
  const [editJson, setEditJson] = useState('');
  const [sourcePreview, setSourcePreview] = useState<SourceExcerpt>();
  const [entityForm, setEntityForm] = useState<{ id?: string; type: EntityType; canonicalName: string; aliases: string }>({ type: 'location', canonicalName: '', aliases: '' });
  const [showEntityForm, setShowEntityForm] = useState(false);
  const [knowledgeCharacterId, setKnowledgeCharacterId] = useState('');
  const [knowledgeOrder, setKnowledgeOrder] = useState(0);
  const [knowledgeResult, setKnowledgeResult] = useState<KnowledgeAtTimeResult>();
  const [versions, setVersions] = useState<DocumentVersion[]>([]);
  const [showManualForm, setShowManualForm] = useState(false);
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [showReconcileModal, setShowReconcileModal] = useState(false);
  const [quickSearchInput, setQuickSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchEntityId, setSearchEntityId] = useState('');
  const [extractVersionId, setExtractVersionId] = useState('');
  const [notice, setNotice] = useState('');
  const [noticeHasCandidates, setNoticeHasCandidates] = useState(false);
  const [expandedJsonIds, setExpandedJsonIds] = useState<Set<string>>(new Set());
  const [manualMode, setManualMode] = useState<'form' | 'json'>('form');
  const [manualForm, setManualForm] = useState<ManualFormState>(() => createDefaultManualForm('canon_fact'));
  const [manual, setManual] = useState<{ type: ProposedRecordType; versionId: string; quote: string; startOffset: number; payload: string }>({
    type: 'canon_fact', versionId: '', quote: '', startOffset: 0,
    payload: JSON.stringify(MANUAL_TEMPLATES.canon_fact, null, 2),
  });

  const names = useMemo(() => new Map(snapshot.entities.map(entity => [entity.id, entity.canonicalName])), [snapshot.entities]);
  const currentProject = session.getCurrent();
  const writingModeLabels = unitLabels(getWritingMode(currentProject ?? undefined));
  const chapterNumbers = useMemo(
    () => new Map((currentProject?.chapters ?? []).map(c => [c.id, { number: c.number, title: c.title }])),
    [currentProject?.chapters, versions],
  );
  const chronologyCtx = useMemo(
    () => buildChronologyContext(
      currentProject?.chapters ?? [],
      currentProject?.volumes ?? [],
      snapshot.sources,
      writingModeLabels.chapter,
    ),
    [currentProject?.chapters, currentProject?.volumes, snapshot.sources, writingModeLabels.chapter],
  );
  const sourceIdsByRecord = useMemo(() => {
    const result = new Map<string, string[]>();
    for (const source of snapshot.sources) result.set(source.recordId, [...(result.get(source.recordId) ?? []), source.id]);
    return result;
  }, [snapshot.sources]);
  const conflictsById = useMemo(
    () => new Map(snapshot.conflicts.map(conflict => [conflict.id, conflict])),
    [snapshot.conflicts],
  );
  const summary = useMemo(() => memorySummary({ projectId, versions, candidates,
    chapters: currentProject?.id === projectId ? currentProject.chapters : [] }, snapshot),
    [projectId, versions, candidates, currentProject, snapshot]);
  const changes = summary.versions.get(extractVersionId);
  const filteredProposals = useMemo(() => snapshot.proposals.filter(row => {
    const statusMatch = proposalStatusFilter === 'all'
      ? true
      : proposalStatusFilter === 'accepted'
        ? row.status === 'accepted' || row.status === 'edited'
        : row.status === proposalStatusFilter;
    const typeMatch = proposalTypeFilter === 'all' || row.proposedRecordType === proposalTypeFilter;
    return row.projectId === projectId && statusMatch && typeMatch && (!versionOnly || changes?.proposalIds.has(row.id));
  }), [projectId, proposalStatusFilter, proposalTypeFilter, snapshot.proposals, versionOnly, changes]);
  const selectableProposals = useMemo(
    () => filteredProposals.filter(row => summary.lowRiskIds.has(row.id)),
    [filteredProposals, summary],
  );
  const selectedLowRiskIds = useMemo(
    () => selectableProposals.filter(row => selected.has(row.id)).map(row => row.id),
    [selectableProposals, selected],
  );
  const allLowRiskSelected = selectableProposals.length > 0 && selectedLowRiskIds.length === selectableProposals.length;
  const visibleProposals = useMemo(
    () => filteredProposals.slice(0, proposalVisibleLimit),
    [filteredProposals, proposalVisibleLimit],
  );

  useEffect(() => {
    const validIds = new Set(selectableProposals.map(row => row.id));
    setSelected(previous => {
      if (previous.size === 0) return previous;
      const next = new Set([...previous].filter(id => validIds.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [selectableProposals]);

  useEffect(() => {
    setProposalVisibleLimit(50);
  }, [projectId, proposalStatusFilter, proposalTypeFilter]);

  useEffect(() => {
    if (selectAllLowRiskRef.current) {
      selectAllLowRiskRef.current.indeterminate = selectedLowRiskIds.length > 0 && !allLowRiskSelected;
    }
  }, [allLowRiskSelected, selectedLowRiskIds.length]);

  const listCandidates = useCallback(async () => (await candidateService.list(projectId))
    .filter(row => row.targetType === 'memory' && (row.taskType === 'memory_extract' || row.taskType === 'manual_memory_entry')), [projectId]);
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      await session.saveNow();
      const [nextSnapshot, nextVersions, nextCandidates] = await Promise.all([
        memoryService.getSnapshot(projectId), memoryService.listDocumentVersions(projectId), listCandidates(),
      ]);
      setSnapshot(nextSnapshot);
      setCandidates(nextCandidates);
      setVersions(nextVersions);
      setExtractVersionId(current => nextVersions.some(v => v.id === current) ? current : nextVersions[0]?.id || '');
      if (!manual.versionId && nextVersions[0]) setManual(previous => ({ ...previous, versionId: nextVersions[0].id }));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '无法读取记忆数据');
      session.onError(loadError);
    } finally { setLoading(false); }
  }, [projectId, session, listCandidates]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setTab(initialTab); }, [initialTab, projectId]);

  const runMutation = async (action: () => Promise<void>, reloadProject = false) => {
    setBusy(true);
    setError('');
    try {
      const [nextSnapshot, nextCandidates] = await session.runExclusive(async () => {
        await session.saveNow();
        await action();
        if (reloadProject) await session.reload();
        return Promise.all([memoryService.getSnapshot(projectId), listCandidates()]);
      });
      setCandidates(nextCandidates);
      setSnapshot(nextSnapshot);
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : '操作失败');
      session.onError(mutationError);
    } finally { setBusy(false); }
  };

  const openSource = async (sourceId: string) => {
    const excerpt = await retrievalService.getSourceExcerpt(sourceId);
    if (!excerpt) { setError('来源版本已不存在或偏移失效'); return; }
    if (onNavigateSource) onNavigateSource(excerpt);
    else setSourcePreview(excerpt);
  };

  const sourceButtons = (recordId: string, explicit: string[] = []) => {
    const ids = explicit.length ? explicit : sourceIdsByRecord.get(recordId) ?? [];
    return ids.map((sourceId, index) => (
      <button key={sourceId} type="button" title="查看原文来源" onClick={() => void openSource(sourceId)}
        className="inline-flex items-center gap-1 text-xs text-rose-700 hover:text-rose-900">
        <ExternalLink size={12} /> 原文 {index + 1}
      </button>
    ));
  };

  const review = (proposal: MemoryProposal, action: 'accept' | 'reject') => runMutation(async () => {
    await memoryService.reviewProposal(proposal.id, { action, note: action === 'reject' ? '作者拒绝' : undefined });
  });

  const submitEdit = () => runMutation(async () => {
    if (!editing) return;
    await memoryService.reviewProposal(editing.id, { action: 'edit', editedPayload: JSON.parse(editJson), note: '作者编辑后接受' });
    setEditing(undefined);
  });

  const toggleSelectAllLowRisk = () => {
    if (allLowRiskSelected) setSelected(new Set());
    else setSelected(new Set(selectableProposals.map(row => row.id)));
  };

  const bulkAccept = async () => {
    const targetIds = selectedLowRiskIds;
    if (targetIds.length === 0) return;
    setNotice('');
    setNoticeHasCandidates(false);
    setBulkProgress({ action: 'accept', completed: 0, total: targetIds.length });
    try {
      await runMutation(async () => {
        const current = session.getCurrent();
        if (current?.id !== projectId) throw new Error('作品已切换，请刷新。');
        const latest = memorySummary({ projectId, versions, chapters: current.chapters, candidates: await listCandidates() },
          await memoryService.getSnapshot(projectId));
        if (targetIds.some(id => !latest.lowRiskIds.has(id))) throw new Error('提案风险或来源已变化，请刷新后重新选择。');
        const reviewed = await memoryService.bulkAcceptLowRisk(projectId, targetIds, {
          chunkSize: 50,
          onProgress: progress => setBulkProgress({ action: 'accept', ...progress }),
        });
        setSelected(new Set());
        setNotice(`已批量接受 ${reviewed.length} 条低风险记忆提案并写入正典。`);
      });
    } finally {
      setBulkProgress(null);
    }
  };

  const bulkReject = async () => {
    const targetIds = selectedLowRiskIds;
    if (targetIds.length === 0) return;
    setNotice('');
    setNoticeHasCandidates(false);
    setBulkProgress({ action: 'reject', completed: 0, total: targetIds.length });
    try {
      await runMutation(async () => {
        const reviewed = await memoryService.bulkReject(projectId, targetIds, '作者批量拒绝', {
          chunkSize: 50,
          onProgress: progress => setBulkProgress({ action: 'reject', ...progress }),
        });
        setSelected(new Set());
        setNotice(`已批量拒绝 ${reviewed.length} 条记忆提案。`);
      });
    } finally {
      setBulkProgress(null);
    }
  };

  const saveEntity = () => runMutation(async () => {
    await memoryService.upsertEntity(projectId, {
      id: entityForm.id,
      type: entityForm.type,
      canonicalName: entityForm.canonicalName,
      aliases: entityForm.aliases.split(/[，,\n]/).map(value => value.trim()).filter(Boolean),
    });
    setShowEntityForm(false);
    setEntityForm({ type: 'location', canonicalName: '', aliases: '' });
  }, true);

  const editEntity = (entity: StoryEntity) => {
    setEntityForm({ id: entity.id, type: entity.type, canonicalName: entity.canonicalName, aliases: entity.aliases.join('，') });
    setShowEntityForm(true);
  };

  const queryKnowledge = async () => {
    if (!knowledgeCharacterId) return;
    setKnowledgeResult(await memoryService.getCharacterKnowledgeAt(projectId, knowledgeCharacterId, { timelineId: 'main', order: knowledgeOrder }));
  };

  const createManualProposal = () => runMutation(async () => {
    const proposedPayload = manualMode === 'form'
      ? buildManualProposalPayload(manual.type, manualForm)
      : JSON.parse(manual.payload);
    await memoryService.createManualProposal({
      projectId,
      proposedRecordType: manual.type,
      proposedPayload,
      documentVersionId: manual.versionId,
      quote: manual.quote,
      startOffset: manual.startOffset,
    });
    setShowManualForm(false);
    setManualForm(createDefaultManualForm(manual.type));
  });

  const auditPendingProposals = async () => {
    const pending = snapshot.proposals.filter(row => row.status === 'pending');
    if (!pending.length) return;
    const release = activity.begin(undefined, undefined, undefined, 'review');
    if (!release) return;
    setBusy(true); setError(''); setNotice(''); setNoticeHasCandidates(false);
    try {
      await session.saveNow();
      const pendingIds = pending.map(item => item.id);
      const conflictSet = new Set(pending.flatMap(item => item.conflictIds));
      const sourceSet = new Set(pending.flatMap(item => item.sourceIds));
      const result = await withSavedProject(session, projectId, () => taskRunner.run('memory_audit', {
        proposals: pending.map(item => ({
          type: item.proposedRecordType,
          risk: item.risk,
          payload: item.proposedPayload,
        })),
        conflicts: snapshot.conflicts.filter(c => conflictSet.has(c.id)),
        sources: snapshot.sources.filter(s => sourceSet.has(s.id)).map(s => ({ id: s.id, quote: s.anchor.quote })),
      }, { projectId, signal: release.signal }, { targetType: 'memory' }));
      const findings = (result.output as { findings?: AuditFindingInput[] }).findings ?? [];
      if (findings.length > 0) {
        const nextSnapshot = await session.runExclusive(async () => {
          await session.saveNow();
          await memoryService.applyAuditFindings(projectId, pendingIds, findings);
          await session.reload();
          return memoryService.getSnapshot(projectId);
        });
        setSnapshot(nextSnapshot);
      }
      setNotice(findings.length ? `AI 审计完成，已将 ${findings.length} 条风险评估写入待审提案备注。` : 'AI 审计完成，未发现额外风险项。');
    } catch (auditError) {
      if (!release.signal.aborted) {
        setError(auditError instanceof Error ? auditError.message : 'AI 审计失败');
        session.onError(auditError);
      }
    } finally { setBusy(false); release(); }
  };

  const extractMemory = async () => {
    const version = versions.find(item => item.id === extractVersionId);
    if (!version) { setError('请先选择一个不可变正文版本'); return; }
    const release = activity.begin(undefined, { chapterId: version.chapterId, volumeId: version.volumeId }, undefined, 'memory');
    if (!release) return;
    setBusy(true); setError(''); setNotice(''); setNoticeHasCandidates(false);
    try {
      await session.saveNow();
      const openThreads = snapshot.threads
        .filter(t => t.milestone !== 'planned' && (t.status === 'open' || t.status === 'developing'))
        .slice(-40)
        .map(t => ({
          id: t.id,
          title: t.title,
          status: t.status,
          introducedAt: t.introducedAt.label ?? `${t.introducedAt.timelineId}:${t.introducedAt.order}`,
        }));
      const activeRelationships = snapshot.relationships
        .filter(r => r.currentStatus !== 'ended')
        .slice(-40)
        .map(r => ({
          from: names.get(r.fromEntityId) ?? r.fromEntityId,
          to: names.get(r.toEntityId) ?? r.toEntityId,
          relationType: r.relationType,
          currentStage: r.currentStage,
        }));
      const result = await withSavedProject(session, projectId, () => taskRunner.run('memory_extract', {
        documentVersionId: version.id,
        chapterId: version.chapterId,
        chapterNumber: chapterNumbers.get(version.chapterId)?.number,
        content: version.content,
        entities: snapshot.entities.map(entity => ({ id: entity.id, type: entity.type, name: entity.canonicalName, aliases: entity.aliases })),
        confirmedFacts: snapshot.facts.filter(fact => fact.status === 'confirmed').map(fact => ({
          id: fact.id, subjectEntityId: fact.subjectEntityId, predicate: fact.predicate, objectValue: fact.objectValue,
        })),
        ...(openThreads.length ? { openThreads } : {}),
        ...(activeRelationships.length ? { activeRelationships } : {}),
      }, { projectId, signal: release.signal }, { targetType: 'memory', targetId: version.id, baseVersionId: version.id }));
      setCandidates(await listCandidates());
      const warningText = result.warnings.length ? `（${result.warnings.join('；')}）` : '';
      setNotice(`提取候选已保存（${(result.output as { proposals: unknown[] }).proposals.length} 条）${warningText}，请到候选审核中确认后进入记忆提案审核。`);
      setNoticeHasCandidates(true);
    } catch (extractError) {
      if (!release.signal.aborted) {
        setError(extractError instanceof Error ? extractError.message : '记忆提取失败');
      }
    } finally { setBusy(false); release(); }
  };

  const handleUpdateThreadStatus = async (
    threadId: string,
    input: { status: PlotThread['status']; payoffAt?: StoryTime; expectedPayoff?: string; descriptionAppend?: string },
  ) => {
    await runMutation(async () => {
      await memoryService.updatePlotThreadStatus(projectId, threadId, input);
      setNotice('伏笔状态已更新。');
      setNoticeHasCandidates(false);
    });
  };

  const handleConsolidateAllRelationships = async () => {
    await runMutation(async () => {
      const res = await memoryService.consolidateAllDuplicateRelationships(projectId);
      setNotice(
        res.removedRelationships > 0
          ? `已归并 ${res.consolidatedPairs} 组人物关系，移除 ${res.removedRelationships} 条离散记录并生成 ${res.createdEvents} 个演进节点。`
          : '当前没有需要归并的重复人物关系。',
      );
      setNoticeHasCandidates(false);
    });
  };

  const handleRepairStoryOrders = async () => {
    await runMutation(async () => {
      const res = await memoryService.repairAnomalousStoryOrders(projectId);
      setNotice(
        res.totalUpdated > 0
          ? `已校准 ${res.totalUpdated} 条异常故事序值（人物状态 ${res.updatedStates}、事件 ${res.updatedEvents}、正典 ${res.updatedFacts}、认知 ${res.updatedKnowledge}、伏笔 ${res.updatedThreads}）。`
          : '当前没有需要校准的异常故事序值。',
      );
      setNoticeHasCandidates(false);
    });
  };

  const handleApplyReconcile = async (payload: ThreadReconcileApplyPayload) => {
    await runMutation(async () => {
      let updatedCount = 0;
      let mergedCount = 0;
      for (const res of payload.resolutions) {
        const payoffAt = res.status === 'resolved'
          ? {
            timelineId: 'main',
            order: res.payoffChapter ?? 1,
            label: res.payoffLabel || (res.payoffChapter ? `第${res.payoffChapter}${writingModeLabels.chapter}` : '已回收'),
          }
          : undefined;
        await memoryService.updatePlotThreadStatus(projectId, res.threadId, {
          status: res.status,
          ...(payoffAt ? { payoffAt } : {}),
          descriptionAppend: `【AI 梳理依据】${res.reason}`,
        });
        updatedCount += 1;
      }
      for (const merge of payload.merges) {
        await memoryService.mergePlotThreads(projectId, merge.keepThreadId, merge.duplicateThreadIds, {
          descriptionAppend: `【重复合并】${merge.reason}`,
        });
        mergedCount += 1;
      }
      setNotice(`伏笔梳理已应用：更新 ${updatedCount} 条状态，合并 ${mergedCount} 组重复伏笔。`);
      setNoticeHasCandidates(false);
    });
  };

  const submitQuickSearch = (event: React.FormEvent) => {
    event.preventDefault();
    setSearchEntityId('');
    setSearchQuery(quickSearchInput.trim());
    setTab('search');
  };

  const tabs: Array<{ id: Tab; count?: number }> = [
    { id: 'entities', count: snapshot.entities.length },
    { id: 'facts', count: snapshot.facts.length },
    { id: 'events', count: snapshot.events.length },
    { id: 'states', count: snapshot.states.length },
    { id: 'knowledge', count: snapshot.knowledge.length },
    { id: 'relationships', count: snapshot.relationships.length },
    { id: 'threads', count: snapshot.threads.length },
    { id: 'search' },
    { id: 'proposals', count: snapshot.proposals.filter(row => row.status === 'pending').length },
  ];

  const rowClass = 'py-4 border-b border-stone-100 last:border-0';
  return (
    <div className="h-full overflow-auto bg-stone-50">
      <header className="px-6 py-5 border-b border-stone-200 bg-white flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2"><Database size={18} className="text-rose-700" /><h2 className="font-semibold text-stone-900">记忆中心</h2></div>
          <p className="text-xs text-stone-500 mt-1">分类时间线、人物演进与原文证据</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <form onSubmit={submitQuickSearch} className="relative">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-400" />
            <input
              type="search"
              aria-label="快捷搜索记忆与正文"
              value={quickSearchInput}
              onChange={e => setQuickSearchInput(e.target.value)}
              placeholder="搜记忆 / 原文…"
              className="field-input pl-7 pr-2 py-1.5 text-xs w-40 focus:w-52 transition-all"
            />
          </form>
          <ModuleModelPicker moduleKey="memory" compact />
          <select aria-label="AI 记忆提取版本" value={extractVersionId} onChange={event => setExtractVersionId(event.target.value)} className="field-input text-xs max-w-56">
            <option value="">{label('选择正文版本', '本文の版を選択')}</option>{versions.map(version => <option key={version.id} value={version.id}>{formatVersionOptionLabel(version, chapterNumbers)}</option>)}
          </select>
          <button type="button" disabled={loading || busy || !extractVersionId} onClick={() => void extractMemory()} className="btn-primary text-xs"><Sparkles size={13} /> AI 提取</button>
          <button type="button" disabled={loading || busy} onClick={() => setShowBatchModal(true)} className="btn-ghost text-xs"><Layers size={13} /> 批量提取</button>
          <button type="button" title="刷新" onClick={() => void load()} disabled={loading || busy} className="btn-ghost p-2"><RefreshCw size={15} className={loading ? 'animate-spin' : ''} /></button>
        </div>
      </header>

      <nav className="px-6 bg-white border-b border-stone-200 flex gap-1 overflow-x-auto" aria-label="记忆分类">
        {tabs.map(entry => <button key={entry.id} type="button" onClick={() => setTab(entry.id)}
          className={`px-3 py-3 text-xs whitespace-nowrap border-b-2 inline-flex items-center gap-1 ${tab === entry.id ? 'border-rose-600 text-rose-700 font-medium' : 'border-transparent text-stone-500 hover:text-stone-800'}`}>
          {entry.id === 'search' && <Search size={12} />}
          {TAB_LABELS[entry.id]} {entry.count !== undefined && <span className="font-mono text-stone-400">{entry.count}</span>}
        </button>)}
      </nav>

      <main className="max-w-5xl mx-auto p-6">
        {error && <div role="alert" className="mb-4 p-3 border border-rose-200 bg-rose-50 text-sm text-rose-800 rounded">{error}</div>}
        {notice && <div role="status" className="mb-4 p-3 border border-emerald-200 bg-emerald-50 text-sm text-emerald-800 rounded flex items-center justify-between gap-3"><span>{notice}</span>{noticeHasCandidates && onNavigateCandidates && <button type="button" onClick={onNavigateCandidates} className="btn-ghost text-xs whitespace-nowrap bg-white">前往候选审核 <ArrowRight size={12} /></button>}</div>}
        {loading ? <p className="text-sm text-stone-500 py-10">正在读取记忆…</p> : (
          <section className="bg-white border border-stone-200 rounded shadow-sm px-5">
            {tab !== 'proposals' && tab !== 'search' && (
              <MemoryTimelineViews
                projectId={projectId}
                tab={tab}
                snapshot={snapshot}
                chronologyCtx={chronologyCtx}
                names={names}
                chapterUnit={writingModeLabels.chapter}
                volumeUnit={writingModeLabels.volume}
                busy={busy}
                sourceButtons={sourceButtons}
                onSearchEntity={entityId => {
                  setSearchEntityId(entityId);
                  setSearchQuery('');
                  setTab('search');
                }}
                onCreateEntity={() => {
                  setEntityForm({ type: 'location', canonicalName: '', aliases: '' });
                  setShowEntityForm(true);
                }}
                onEditEntity={editEntity}
                onImportAuthorRelations={entityId => {
                  void runMutation(async () => {
                    const result = await memoryService.importRelationshipsFromAuthorNotes(projectId, entityId);
                    if (result.unresolvedNames.length) setError(`未找到关系对象：${result.unresolvedNames.join('、')}`);
                  }, true);
                }}
                onUpdateThreadStatus={handleUpdateThreadStatus}
                onConsolidateAllRelationships={handleConsolidateAllRelationships}
                onRepairStoryOrders={handleRepairStoryOrders}
                onOpenReconcile={() => setShowReconcileModal(true)}
                knowledgeCharacterId={knowledgeCharacterId}
                knowledgeOrder={knowledgeOrder}
                knowledgeResult={knowledgeResult}
                onChangeKnowledgeCharacter={setKnowledgeCharacterId}
                onChangeKnowledgeOrder={setKnowledgeOrder}
                onQueryKnowledge={() => void queryKnowledge()}
              />
            )}
            {tab === 'search' && (
              <MemorySearchPanel
                projectId={projectId}
                snapshot={snapshot}
                chronologyCtx={chronologyCtx}
                names={names}
                initialQuery={searchQuery}
                initialEntityId={searchEntityId}
                sourceButtons={sourceButtons}
                onOpenExcerpt={excerpt => {
                  if (onNavigateSource) onNavigateSource(excerpt);
                  else setSourcePreview(excerpt);
                }}
              />
            )}
            {tab === 'proposals' && <>
              <section className="my-3 rounded-lg border border-paper-300 bg-paper-50 p-4 text-xs leading-6" aria-label="本话变化汇总">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong>本话变化 · {versions.find(v => v.id === extractVersionId)?.revision ? '上方所选版本' : '请选择正文版本'}</strong>
                  <label><input type="checkbox" checked={versionOnly} onChange={e => setVersionOnly(e.target.checked)}/> 仅看此版本的提取提案</label>
                </div>
                {!changes ? <p>未整理</p> : <>
                  {changes.discovered > 0 && <p>发现 {changes.discovered} 项变化，尚未写入设定。{onNavigateCandidates && <button type="button" className="text-rose-700 underline" onClick={onNavigateCandidates}>核对原文并审核候选</button>}</p>}
                  {!changes.discovered && !changes.proposalIds.size && !changes.invalid && !changes.rejected && <p>未发现新变化</p>}
                  <p>待审 {changes.pending}（低风险 {changes.low} · 需复核 {changes.review} · 冲突 {changes.conflict} · 未分类 {changes.unknown}）</p>
                  <p>已确认 {changes.accepted} · 拒绝 {changes.rejected} · 失效 {changes.invalid}</p>
                </>}
              </section>
              <div className="py-3 border-b border-stone-100 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="提案状态筛选"
                      value={proposalStatusFilter}
                      onChange={event => setProposalStatusFilter(event.target.value as 'pending' | 'all' | 'accepted' | 'rejected' | 'invalid')}
                      className="field-input text-xs py-1.5"
                    >
                      <option value="pending">{label('待审核', '確認待ち')}</option>
                      <option value="all">{label('全部状态', 'すべて')}</option>
                      <option value="accepted">{label('已接受', '採用済み')}</option>
                      <option value="rejected">{label('已拒绝', '不採用')}</option>
                      <option value="invalid">{label('无效', '無効')}</option>
                    </select>
                    <select
                      aria-label="提案类型筛选"
                      value={proposalTypeFilter}
                      onChange={event => setProposalTypeFilter(event.target.value as 'all' | ProposedRecordType)}
                      className="field-input text-xs py-1.5"
                    >
                      <option value="all">{label('全部类型', '全種類')}</option>
                      {(Object.keys(RECORD_TYPE_LABELS) as ProposedRecordType[]).map(type => (
                        <option key={type} value={type}>{recordLabel(type)}</option>
                      ))}
                    </select>
                    <span className="text-xs text-stone-400">共 {filteredProposals.length} 条</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={busy || !snapshot.proposals.some(row => row.status === 'pending')} onClick={() => void auditPendingProposals()} className="btn-ghost text-xs"><ShieldAlert size={13} /> AI 审计待审提案</button>
                    <button type="button" onClick={() => setShowManualForm(true)} className="btn-ghost text-xs"><Plus size={13} /> 手动提案</button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 bg-stone-50/70 border border-stone-100 rounded px-3 py-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-1.5 text-xs text-stone-700 cursor-pointer select-none">
                      <input
                        ref={selectAllLowRiskRef}
                        type="checkbox"
                        aria-label="全选当前低风险待审提案"
                        disabled={busy || selectableProposals.length === 0}
                        checked={allLowRiskSelected}
                        onChange={toggleSelectAllLowRisk}
                      />
                      <span>全选当前低风险 ({selectedLowRiskIds.length}/{selectableProposals.length})</span>
                    </label>
                    <span className="text-xs text-stone-400">仅低风险待审支持批量接受，高/中风险请逐条核对</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || selectedLowRiskIds.length === 0}
                      onClick={() => void bulkReject()}
                      className="btn-ghost text-xs text-rose-700 hover:text-rose-900"
                    >
                      {busy && bulkProgress?.action === 'reject'
                        ? <><Loader2 size={13} className="animate-spin" /> 拒绝中 {bulkProgress.completed}/{bulkProgress.total}</>
                        : <><X size={13} /> 拒绝所选{selectedLowRiskIds.length > 0 ? ` (${selectedLowRiskIds.length})` : ''}</>}
                    </button>
                    <button
                      type="button"
                      disabled={busy || selectedLowRiskIds.length === 0}
                      onClick={() => void bulkAccept()}
                      className="btn-primary text-xs"
                    >
                      {busy && bulkProgress?.action === 'accept'
                        ? <><Loader2 size={13} className="animate-spin" /> 接受中 {bulkProgress.completed}/{bulkProgress.total}</>
                        : <><Check size={13} /> 接受所选低风险{selectedLowRiskIds.length > 0 ? ` (${selectedLowRiskIds.length})` : ''}</>}
                    </button>
                  </div>
                </div>
              </div>
              {visibleProposals.map(proposal => {
                const conflicts = proposal.conflictIds
                  .map(conflictId => conflictsById.get(conflictId))
                  .filter((conflict): conflict is NonNullable<typeof conflict> => Boolean(conflict));
                const selectable = summary.lowRiskIds.has(proposal.id);
                const classification = summary.classifications.get(proposal.id) ?? 'unknown';
                const jsonExpanded = expandedJsonIds.has(proposal.id);
                return <div key={proposal.id} className={rowClass}>
                  <div className="flex items-start gap-3">
                    <input aria-label="选择低风险提案" type="checkbox" disabled={!selectable || busy} checked={selected.has(proposal.id)} onChange={event => setSelected(previous => {
                      const next = new Set(previous); if (event.target.checked) next.add(proposal.id); else next.delete(proposal.id); return next;
                    })} className="mt-1" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-medium">{recordLabel(proposal.proposedRecordType)} <span className="text-xs font-normal text-stone-400">({proposal.proposedRecordType})</span></h3><span className={`text-xs ${proposal.risk === 'high' || proposal.risk === 'critical' ? 'text-rose-700 font-medium' : 'text-stone-500'}`}>{proposal.status === 'pending' ? ({ low: '低风险', review: '需复核', conflict: '冲突', unknown: '未分类', invalid: '来源失效' })[classification] : proposal.risk} · {proposal.status}</span></div>
                      <p className="mt-2 text-sm text-stone-800 leading-6 bg-stone-50 border border-stone-100 rounded px-3 py-2">{formatProposalSummary(proposal, names)}</p>
                      {proposal.note && <p className="mt-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded px-3 py-2 whitespace-pre-wrap">{proposal.note}</p>}
                      {jsonExpanded && <div className="mt-2 p-3 bg-stone-50 border border-stone-100 rounded"><JsonBlock value={proposal.proposedPayload} /></div>}
                      {proposal.validationErrors?.length ? <p className="text-xs text-rose-700 mt-2">{proposal.validationErrors.join('；')}</p> : null}
                      {conflicts.map(conflict => <div key={conflict.id} className="text-xs text-amber-800 mt-2"><div className="flex items-start gap-2"><AlertTriangle size={13} className="mt-0.5 flex-shrink-0" /><span>{conflict.type} / {conflict.severity}：{conflict.explanation} {conflict.conflictingRecordIds.length ? `（冲突记录 ${conflict.conflictingRecordIds.join('、')}）` : ''}</span></div>{conflict.conflictingRecordIds.flatMap(recordId => sourceIdsByRecord.get(recordId) ?? []).length > 0 && <div className="flex gap-3 ml-5 mt-1">{conflict.conflictingRecordIds.flatMap(recordId => sourceIdsByRecord.get(recordId) ?? []).map((sourceId, index) => <button key={sourceId} type="button" onClick={() => void openSource(sourceId)} className="inline-flex items-center gap-1 text-amber-800 hover:text-amber-950"><ExternalLink size={11} /> 冲突原文 {index + 1}</button>)}</div>}</div>)}
                      <div className="flex flex-wrap items-center gap-3 mt-3">
                        {sourceButtons(proposal.id, proposal.sourceIds)}
                        <button type="button" onClick={() => setExpandedJsonIds(prev => { const next = new Set(prev); if (next.has(proposal.id)) next.delete(proposal.id); else next.add(proposal.id); return next; })} className="inline-flex items-center gap-1 text-xs text-stone-500 hover:text-stone-900"><Code2 size={12} /> {jsonExpanded ? '收起 JSON' : '查看 JSON'}</button>
                        {proposal.status === 'pending' && <>
                          <button type="button" disabled={busy} onClick={() => void review(proposal, 'accept')} className="inline-flex items-center gap-1 text-xs text-emerald-700 hover:text-emerald-900"><Check size={13} /> 接受</button>
                          <button type="button" disabled={busy} onClick={() => { setEditing(proposal); setEditJson(JSON.stringify(proposal.proposedPayload, null, 2)); }} className="inline-flex items-center gap-1 text-xs text-stone-600 hover:text-stone-900"><Pencil size={13} /> 编辑后接受</button>
                          <button type="button" disabled={busy} onClick={() => void review(proposal, 'reject')} className="inline-flex items-center gap-1 text-xs text-rose-700 hover:text-rose-900"><X size={13} /> 拒绝</button>
                        </>}
                      </div>
                    </div>
                  </div>
                </div>;
              })}
              {filteredProposals.length > visibleProposals.length && (
                <div className="py-4 border-t border-stone-100 flex flex-wrap items-center justify-between gap-3 text-xs text-stone-500">
                  <span>当前显示前 {visibleProposals.length} / {filteredProposals.length} 条</span>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setProposalVisibleLimit(limit => limit + 50)} className="btn-ghost text-xs">加载更多 50 条</button>
                    <button type="button" onClick={() => setProposalVisibleLimit(filteredProposals.length)} className="btn-ghost text-xs">显示全部</button>
                  </div>
                </div>
              )}
            </>}
            {tab === 'proposals' && filteredProposals.length === 0 && (
              <p className="py-12 text-center text-sm text-stone-400">
                {snapshot.proposals.length === 0 ? '此分类尚无记录' : '当前筛选条件下无匹配提案'}
              </p>
            )}
          </section>
        )}
      </main>

      {showEntityForm && <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-6" role="dialog" aria-modal="true" aria-label="编辑实体"><div className="bg-white border border-stone-200 rounded shadow-xl w-full max-w-md p-5">
        <div className="flex items-center justify-between mb-4"><h3 className="font-medium">{entityForm.id ? '编辑实体' : '新建实体'}</h3><button type="button" title="关闭" onClick={() => setShowEntityForm(false)} className="p-1 text-stone-500"><X size={17} /></button></div>
        <div className="space-y-3"><label className="block text-xs text-stone-600"><span className="block mb-1">类型</span><select disabled={entityForm.id !== undefined && snapshot.entities.find(entity => entity.id === entityForm.id)?.type === 'character'} value={entityForm.type} onChange={event => setEntityForm(previous => ({ ...previous, type: event.target.value as EntityType }))} className="w-full border border-stone-300 rounded px-3 py-2 bg-white"><option value="character">{label('角色', '登場人物')}</option><option value="location">{label('地点', '場所')}</option><option value="organization">{label('组织', '組織')}</option><option value="item">{label('物品', 'アイテム')}</option><option value="concept">{label('概念', '概念')}</option><option value="creature">{label('生物', '生き物')}</option></select></label><label className="block text-xs text-stone-600"><span className="block mb-1">正名</span><input autoFocus value={entityForm.canonicalName} onChange={event => setEntityForm(previous => ({ ...previous, canonicalName: event.target.value }))} className="w-full border border-stone-300 rounded px-3 py-2" /></label><label className="block text-xs text-stone-600"><span className="block mb-1">别名（逗号分隔）</span><input value={entityForm.aliases} onChange={event => setEntityForm(previous => ({ ...previous, aliases: event.target.value }))} className="w-full border border-stone-300 rounded px-3 py-2" /></label></div>
        <div className="flex justify-end gap-2 mt-5"><button type="button" onClick={() => setShowEntityForm(false)} className="btn-ghost text-sm">取消</button><button type="button" disabled={busy || !entityForm.canonicalName.trim()} onClick={() => void saveEntity()} className="btn-primary text-sm"><Check size={14} /> 保存</button></div>
      </div></div>}

      {showManualForm && <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-6" role="dialog" aria-modal="true" aria-label="手动记忆提案"><div className="bg-white border border-stone-200 rounded shadow-xl w-full max-w-2xl p-5 max-h-[90vh] overflow-auto">
        <div className="flex items-center justify-between mb-4">
          <div><h3 className="font-medium">手动记忆提案</h3><p className="text-xs text-stone-500 mt-1">提案仍需审核，来源必须精确匹配不可变版本。</p></div>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded border border-stone-200 p-0.5 text-xs">
              <button type="button" onClick={() => setManualMode('form')} className={`px-2 py-1 rounded ${manualMode === 'form' ? 'bg-rose-50 text-rose-700 font-medium' : 'text-stone-500'}`}>结构化表单</button>
              <button type="button" onClick={() => { setManual(prev => ({ ...prev, payload: JSON.stringify(buildManualProposalPayload(prev.type, manualForm), null, 2) })); setManualMode('json'); }} className={`px-2 py-1 rounded ${manualMode === 'json' ? 'bg-rose-50 text-rose-700 font-medium' : 'text-stone-500'}`}>高级 JSON</button>
            </div>
            <button type="button" title="关闭" onClick={() => setShowManualForm(false)} className="p-1 text-stone-500"><X size={17} /></button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs text-stone-600"><span className="block mb-1">记录类型</span><select value={manual.type} onChange={event => { const type = event.target.value as ProposedRecordType; setManual(previous => ({ ...previous, type, payload: JSON.stringify(MANUAL_TEMPLATES[type], null, 2) })); setManualForm(createDefaultManualForm(type)); }} className="w-full border border-stone-300 rounded px-3 py-2 bg-white">{(Object.keys(MANUAL_TEMPLATES) as ProposedRecordType[]).map(type => <option key={type} value={type}>{recordLabel(type)}</option>)}</select></label>
          <label className="text-xs text-stone-600"><span className="block mb-1">不可变正文版本</span><select value={manual.versionId} onChange={event => setManual(previous => ({ ...previous, versionId: event.target.value }))} className="w-full border border-stone-300 rounded px-3 py-2 bg-white"><option value="">{label('选择版本', '版を選択')}</option>{versions.map(version => <option key={version.id} value={version.id}>{formatVersionOptionLabel(version, chapterNumbers, true)}</option>)}</select></label>
        </div>
        {manualMode === 'json' ? (
          <label className="block text-xs text-stone-600 mt-3"><span className="block mb-1">结构化载荷</span><textarea value={manual.payload} onChange={event => setManual(previous => ({ ...previous, payload: event.target.value }))} className="w-full h-48 font-mono text-xs border border-stone-300 rounded p-3" /></label>
        ) : (
          <div className="mt-3 p-3 bg-stone-50 border border-stone-200 rounded space-y-3 text-xs text-stone-600">
            {manual.type === 'canon_fact' && <>
              <div className="grid grid-cols-2 gap-3">
                <label><span className="block mb-1">主体实体 *</span><select value={manualForm.subjectEntityId} onChange={e => setManualForm(f => ({ ...f, subjectEntityId: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="">{label('选择实体', '対象を選択')}</option>{snapshot.entities.map(ent => <option key={ent.id} value={ent.id}>{ent.canonicalName}（{ent.type}）</option>)}</select></label>
                <label><span className="block mb-1">重要度</span><select value={manualForm.importance} onChange={e => setManualForm(f => ({ ...f, importance: e.target.value as ManualFormState['importance'] }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="low">{label('低', '低')}</option><option value="normal">{label('普通', '通常')}</option><option value="high">{label('高', '高')}</option><option value="critical">{label('关键', '最重要')}</option></select></label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label><span className="block mb-1">属性/谓词 *</span><input value={manualForm.predicate} onChange={e => setManualForm(f => ({ ...f, predicate: e.target.value }))} placeholder="如：持有 / 身份 / 出身" className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
                <label><span className="block mb-1">属性值 *</span><input value={manualForm.objectValue} onChange={e => setManualForm(f => ({ ...f, objectValue: e.target.value }))} placeholder="如：银钥匙" className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label><span className="block mb-1">关联对象实体（可选）</span><select value={manualForm.objectEntityId} onChange={e => setManualForm(f => ({ ...f, objectEntityId: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="">无</option>{snapshot.entities.map(ent => <option key={ent.id} value={ent.id}>{ent.canonicalName}（{ent.type}）</option>)}</select></label>
                <label><span className="block mb-1">备注（可选）</span><input value={manualForm.notes} onChange={e => setManualForm(f => ({ ...f, notes: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
              </div>
            </>}
            {manual.type === 'story_event' && <>
              <div className="grid grid-cols-2 gap-3">
                <label><span className="block mb-1">事件标题 *</span><input value={manualForm.title} onChange={e => setManualForm(f => ({ ...f, title: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
                <label><span className="block mb-1">发生地点（可选）</span><select value={manualForm.locationEntityId} onChange={e => setManualForm(f => ({ ...f, locationEntityId: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="">{label('未指定', '指定なし')}</option>{snapshot.entities.map(ent => <option key={ent.id} value={ent.id}>{ent.canonicalName}（{ent.type}）</option>)}</select></label>
              </div>
              <label className="block"><span className="block mb-1">事件概述</span><input value={manualForm.summary} onChange={e => setManualForm(f => ({ ...f, summary: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
              <div><span className="block mb-1">参与实体</span><div className="flex flex-wrap gap-2">{snapshot.entities.map(ent => <label key={ent.id} className="inline-flex items-center gap-1 bg-white border border-stone-200 rounded px-2 py-1"><input type="checkbox" checked={manualForm.participantEntityIds.includes(ent.id)} onChange={e => setManualForm(f => ({ ...f, participantEntityIds: e.target.checked ? [...f.participantEntityIds, ent.id] : f.participantEntityIds.filter(id => id !== ent.id) }))} />{ent.canonicalName}</label>)}</div></div>
            </>}
            {manual.type === 'character_state' && <>
              <div className="grid grid-cols-2 gap-3">
                <label><span className="block mb-1">角色 *</span><select value={manualForm.characterEntityId} onChange={e => setManualForm(f => ({ ...f, characterEntityId: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="">{label('选择角色', '人物を選択')}</option>{snapshot.entities.map(ent => <option key={ent.id} value={ent.id}>{ent.canonicalName}（{ent.type}）</option>)}</select></label>
                <label><span className="block mb-1">当前地点（可选）</span><select value={manualForm.locationEntityId} onChange={e => setManualForm(f => ({ ...f, locationEntityId: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="">{label('未指定', '指定なし')}</option>{snapshot.entities.map(ent => <option key={ent.id} value={ent.id}>{ent.canonicalName}（{ent.type}）</option>)}</select></label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label><span className="block mb-1">身体状态</span><input value={manualForm.physicalCondition} onChange={e => setManualForm(f => ({ ...f, physicalCondition: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
                <label><span className="block mb-1">情绪状态</span><input value={manualForm.emotionalCondition} onChange={e => setManualForm(f => ({ ...f, emotionalCondition: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
              </div>
              <label className="block"><span className="block mb-1">当前目标（逗号分隔）</span><input value={manualForm.goalsText} onChange={e => setManualForm(f => ({ ...f, goalsText: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
            </>}
            {manual.type === 'character_knowledge' && <>
              <div className="grid grid-cols-3 gap-3">
                <label><span className="block mb-1">角色 *</span><select value={manualForm.characterEntityId} onChange={e => setManualForm(f => ({ ...f, characterEntityId: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="">{label('选择角色', '人物を選択')}</option>{snapshot.entities.map(ent => <option key={ent.id} value={ent.id}>{ent.canonicalName}（{ent.type}）</option>)}</select></label>
                <label><span className="block mb-1">认知状态</span><select value={manualForm.knowledgeStatus} onChange={e => setManualForm(f => ({ ...f, knowledgeStatus: e.target.value as ManualFormState['knowledgeStatus'] }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="unknown">{label('未知', '不明')}</option><option value="suspected">{label('怀疑', '疑っている')}</option><option value="believed">{label('相信', '信じている')}</option><option value="confirmed">{label('已确认', '確認済み')}</option><option value="disproved">{label('已证伪', '否定済み')}</option></select></label>
                <label><span className="block mb-1">置信度 (0–1)</span><input type="number" min={0} max={1} step={0.1} value={manualForm.confidence} onChange={e => setManualForm(f => ({ ...f, confidence: Number(e.target.value) }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label><span className="block mb-1">关联事实（与事件二选一）</span><select value={manualForm.targetFactId} onChange={e => setManualForm(f => ({ ...f, targetFactId: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="">{label('不选', '選択なし')}</option>{snapshot.facts.map(fact => <option key={fact.id} value={fact.id}>{names.get(fact.subjectEntityId) ?? fact.subjectEntityId} · {fact.predicate} = {fact.objectValue}</option>)}</select></label>
                <label><span className="block mb-1">关联事件（与事实二选一）</span><select value={manualForm.targetEventId} onChange={e => setManualForm(f => ({ ...f, targetEventId: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="">{label('不选', '選択なし')}</option>{snapshot.events.map(ev => <option key={ev.id} value={ev.id}>{ev.title}</option>)}</select></label>
              </div>
            </>}
            {manual.type === 'relationship' && <>
              <div className="grid grid-cols-2 gap-3">
                <label><span className="block mb-1">主体 *</span><select value={manualForm.fromEntityId} onChange={e => setManualForm(f => ({ ...f, fromEntityId: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="">{label('选择实体', '対象を選択')}</option>{snapshot.entities.map(ent => <option key={ent.id} value={ent.id}>{ent.canonicalName}（{ent.type}）</option>)}</select></label>
                <label><span className="block mb-1">对象 *</span><select value={manualForm.toEntityId} onChange={e => setManualForm(f => ({ ...f, toEntityId: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="">{label('选择实体', '対象を選択')}</option>{snapshot.entities.map(ent => <option key={ent.id} value={ent.id}>{ent.canonicalName}（{ent.type}）</option>)}</select></label>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <label><span className="block mb-1">关系类型 *</span><input value={manualForm.relationType} onChange={e => setManualForm(f => ({ ...f, relationType: e.target.value }))} placeholder="如：搭档 / 敌对" className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
                <label><span className="block mb-1">当前阶段</span><input value={manualForm.currentStage} onChange={e => setManualForm(f => ({ ...f, currentStage: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
                <label><span className="block mb-1">状态</span><select value={manualForm.currentStatus} onChange={e => setManualForm(f => ({ ...f, currentStatus: e.target.value as ManualFormState['currentStatus'] }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="active">{label('持续中', '継続中')}</option><option value="ended">{label('已结束', '終了')}</option><option value="unknown">{label('未知', '不明')}</option></select></label>
              </div>
            </>}
            {manual.type === 'plot_thread' && <>
              <div className="grid grid-cols-3 gap-3">
                <label><span className="block mb-1">线索类型</span><select value={manualForm.threadType} onChange={e => setManualForm(f => ({ ...f, threadType: e.target.value as ManualFormState['threadType'] }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="foreshadowing">{label('伏笔', '伏線')}</option><option value="promise">{label('承诺', '約束')}</option><option value="mystery">{label('谜团', '謎')}</option></select></label>
                <label><span className="block mb-1">标题 *</span><input value={manualForm.title} onChange={e => setManualForm(f => ({ ...f, title: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
                <label><span className="block mb-1">状态</span><select value={manualForm.threadStatus} onChange={e => setManualForm(f => ({ ...f, threadStatus: e.target.value as ManualFormState['threadStatus'] }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white"><option value="open">{label('已埋下', '未回収')}</option><option value="developing">{label('推进中', '進行中')}</option><option value="resolved">{label('已回收', '回収済み')}</option><option value="abandoned">{label('已放弃', '破棄')}</option></select></label>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label><span className="block mb-1">描述</span><input value={manualForm.description} onChange={e => setManualForm(f => ({ ...f, description: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
                <label><span className="block mb-1">预期回收（可选）</span><input value={manualForm.expectedPayoff} onChange={e => setManualForm(f => ({ ...f, expectedPayoff: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
              </div>
            </>}
            {['story_event', 'character_state', 'character_knowledge', 'plot_thread'].includes(manual.type) && (
              <div className="grid grid-cols-3 gap-3 pt-1 border-t border-stone-200">
                <label><span className="block mb-1">时间线</span><input value={manualForm.timelineId} onChange={e => setManualForm(f => ({ ...f, timelineId: e.target.value }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
                <label><span className="block mb-1">故事序值</span><input type="number" value={manualForm.storyOrder} onChange={e => setManualForm(f => ({ ...f, storyOrder: Number(e.target.value) }))} className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
                <label><span className="block mb-1">时刻标签（可选）</span><input value={manualForm.storyLabel} onChange={e => setManualForm(f => ({ ...f, storyLabel: e.target.value }))} placeholder="如：第一卷第三日夜" className="w-full border border-stone-300 rounded px-2.5 py-1.5 bg-white" /></label>
              </div>
            )}
          </div>
        )}
        <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-3 mt-3"><label className="text-xs text-stone-600"><span className="block mb-1">起始偏移</span><input type="number" min={0} value={manual.startOffset} onChange={event => setManual(previous => ({ ...previous, startOffset: Number(event.target.value) }))} className="w-full border border-stone-300 rounded px-3 py-2" /></label><label className="text-xs text-stone-600"><span className="block mb-1">原文摘录（自动查找首次出现位置，可手动改偏移）</span><input value={manual.quote} onChange={event => { const quote = event.target.value; const selectedVersion = versions.find(version => version.id === manual.versionId); const found = selectedVersion?.content.indexOf(quote) ?? -1; setManual(previous => ({ ...previous, quote, startOffset: quote && found >= 0 ? found : previous.startOffset })); }} className="w-full border border-stone-300 rounded px-3 py-2" /></label></div>
        <div className="flex justify-end gap-2 mt-5"><button type="button" onClick={() => setShowManualForm(false)} className="btn-ghost text-sm">取消</button><button type="button" disabled={busy || !manual.versionId || !manual.quote} onClick={() => void createManualProposal()} className="btn-primary text-sm"><Check size={14} /> 校验并创建</button></div>
      </div></div>}

      {editing && <div className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-6" role="dialog" aria-modal="true" aria-label="编辑提案">
        <div className="bg-white border border-stone-200 rounded shadow-xl w-full max-w-2xl p-5">
          <div className="flex items-center justify-between mb-3"><h3 className="font-medium text-stone-900">编辑后接受</h3><button type="button" title="关闭" onClick={() => setEditing(undefined)} className="p-1 text-stone-500"><X size={17} /></button></div>
          <textarea aria-label="提案 JSON" value={editJson} onChange={event => setEditJson(event.target.value)} className="w-full h-72 font-mono text-xs border border-stone-300 rounded p-3 focus:outline-none focus:border-rose-500" />
          <div className="flex justify-end gap-2 mt-4"><button type="button" onClick={() => setEditing(undefined)} className="btn-ghost text-sm">取消</button><button type="button" disabled={busy} onClick={() => void submitEdit()} className="btn-primary text-sm"><Check size={14} /> 验证并接受</button></div>
        </div>
      </div>}

      {sourcePreview && <SourceViewer source={sourcePreview} onClose={() => setSourcePreview(undefined)} />}
      {showBatchModal && (
        <Suspense fallback={null}>
          <BatchMemoryExtractModal
            projectId={projectId}
            onClose={() => setShowBatchModal(false)}
            onCompleted={load}
            onNavigateCandidates={onNavigateCandidates}
          />
        </Suspense>
      )}
      {showReconcileModal && (
        <Suspense fallback={null}>
          <ThreadReconcileModal
            projectId={projectId}
            threads={snapshot.threads}
            busy={busy}
            onClose={() => setShowReconcileModal(false)}
            onApply={handleApplyReconcile}
          />
        </Suspense>
      )}
    </div>
  );
}

