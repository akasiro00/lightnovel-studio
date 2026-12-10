import React, { useEffect, useMemo, useState } from 'react';
import {
  Check, ChevronDown, ChevronRight, FileInput, GitMerge, Layers, Pencil, Plus, RotateCcw, Search, Sparkles, X,
} from 'lucide-react';
import type { EntityType, PlotThread, StoryEntity, StoryTime } from '../v2-types';
import type { KnowledgeAtTimeResult, MemoryCenterSnapshot } from '../services/memory-service';
import {
  ENTITY_TYPE_LABELS,
  ENTITY_TYPE_ORDER,
  groupEntitiesByCategory,
  groupEventsByVolume,
  groupFactsByEntity,
  groupKnowledgeByCharacter,
  groupPlotThreadsByStatus,
  groupRelationshipsByPair,
  groupStatesByCharacter,
  type MemoryChronologyContext,
} from '../utils/memory-organizer';

export type MemoryContentTab =
  | 'entities'
  | 'facts'
  | 'events'
  | 'states'
  | 'knowledge'
  | 'relationships'
  | 'threads';

export interface MemoryTimelineViewsProps {
  projectId: string;
  tab: MemoryContentTab;
  snapshot: MemoryCenterSnapshot;
  chronologyCtx: MemoryChronologyContext;
  names: Map<string, string>;
  chapterUnit: string;
  volumeUnit: string;
  busy: boolean;
  sourceButtons: (recordId: string, explicit?: string[]) => React.ReactNode;
  onSearchEntity: (entityId: string) => void;
  onCreateEntity: () => void;
  onEditEntity: (entity: StoryEntity) => void;
  onImportAuthorRelations: (entityId: string) => void;
  onUpdateThreadStatus: (
    threadId: string,
    input: { status: PlotThread['status']; payoffAt?: StoryTime; expectedPayoff?: string; descriptionAppend?: string },
  ) => Promise<void>;
  onConsolidateAllRelationships: () => Promise<void>;
  onRepairStoryOrders?: () => Promise<void>;
  onOpenReconcile: () => void;
  knowledgeCharacterId: string;
  knowledgeOrder: number;
  knowledgeResult?: KnowledgeAtTimeResult;
  onChangeKnowledgeCharacter: (id: string) => void;
  onChangeKnowledgeOrder: (order: number) => void;
  onQueryKnowledge: () => void;
}

const IMPORTANCE_CLASS: Record<string, string> = {
  critical: 'bg-rose-100 text-rose-800 border-rose-200',
  high: 'bg-amber-100 text-amber-800 border-amber-200',
  normal: 'bg-stone-100 text-stone-600 border-stone-200',
  low: 'bg-stone-50 text-stone-400 border-stone-200',
};

const THREAD_TYPE_LABELS: Record<PlotThread['type'], string> = {
  foreshadowing: '伏笔',
  promise: '约定/承诺',
  mystery: '谜团',
};

const THREAD_STATUS_BADGE: Record<PlotThread['status'], { label: string; className: string }> = {
  open: { label: '未回收', className: 'bg-amber-50 text-amber-800 border-amber-200' },
  developing: { label: '推进中', className: 'bg-sky-50 text-sky-800 border-sky-200' },
  resolved: { label: '已回收', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  abandoned: { label: '已废弃', className: 'bg-stone-100 text-stone-500 border-stone-200' },
};

export default function MemoryTimelineViews({
  projectId,
  tab,
  snapshot,
  chronologyCtx,
  names,
  chapterUnit,
  volumeUnit,
  busy,
  sourceButtons,
  onSearchEntity,
  onCreateEntity,
  onEditEntity,
  onImportAuthorRelations,
  onUpdateThreadStatus,
  onConsolidateAllRelationships,
  onRepairStoryOrders,
  onOpenReconcile,
  knowledgeCharacterId,
  knowledgeOrder,
  knowledgeResult,
  onChangeKnowledgeCharacter,
  onChangeKnowledgeOrder,
  onQueryKnowledge,
}: MemoryTimelineViewsProps) {
  const [entityTypeFilter, setEntityTypeFilter] = useState<'all' | EntityType>('all');
  const [factEntityFilter, setFactEntityFilter] = useState<string>('all');
  const [factImportanceFilter, setFactImportanceFilter] = useState<'all' | 'critical' | 'high' | 'normal' | 'low'>('all');
  const [eventVolumeFilter, setEventVolumeFilter] = useState<string>('all');
  const [eventEntityFilter, setEventEntityFilter] = useState<string>('all');
  const [stateCharFilter, setStateCharFilter] = useState<string>('all');
  const [relCharFilter, setRelCharFilter] = useState<string>('all');
  const [threadStatusFilter, setThreadStatusFilter] = useState<'all' | 'active' | PlotThread['status']>('all');
  const [threadTypeFilter, setThreadTypeFilter] = useState<'all' | PlotThread['type']>('all');
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [expandedVolumeLimits, setExpandedVolumeLimits] = useState<Record<string, number>>({});
  const [resolvingThreadId, setResolvingThreadId] = useState<string | null>(null);
  const [resolveChapterInput, setResolveChapterInput] = useState<string>('');
  const [resolveLabelInput, setResolveLabelInput] = useState<string>('');
  const [resolveNoteInput, setResolveNoteInput] = useState<string>('');

  useEffect(() => {
    setExpandedGroups(new Set());
    setExpandedVolumeLimits({});
    setResolvingThreadId(null);
  }, [projectId, tab]);

  const entitiesById = useMemo(
    () => new Map(snapshot.entities.map(entity => [entity.id, entity])),
    [snapshot.entities],
  );
  const factsById = useMemo(
    () => new Map(snapshot.facts.map(fact => [fact.id, fact])),
    [snapshot.facts],
  );
  const eventsById = useMemo(
    () => new Map(snapshot.events.map(ev => [ev.id, ev])),
    [snapshot.events],
  );

  const entityGroups = useMemo(
    () => groupEntitiesByCategory(snapshot, chronologyCtx),
    [chronologyCtx, snapshot],
  );
  const factGroups = useMemo(
    () => groupFactsByEntity(snapshot.facts, entitiesById, chronologyCtx),
    [chronologyCtx, entitiesById, snapshot.facts],
  );
  const eventGroups = useMemo(
    () => groupEventsByVolume(snapshot.events, chronologyCtx, volumeUnit),
    [chronologyCtx, snapshot.events, volumeUnit],
  );
  const stateGroups = useMemo(
    () => groupStatesByCharacter(snapshot.states, entitiesById, chronologyCtx),
    [chronologyCtx, entitiesById, snapshot.states],
  );
  const knowledgeGroups = useMemo(
    () => groupKnowledgeByCharacter(snapshot.knowledge, entitiesById, factsById, eventsById, chronologyCtx),
    [chronologyCtx, entitiesById, eventsById, factsById, snapshot.knowledge],
  );
  const relationshipGroups = useMemo(
    () => groupRelationshipsByPair(snapshot.relationships, snapshot.relationshipEvents, entitiesById, chronologyCtx),
    [chronologyCtx, entitiesById, snapshot.relationshipEvents, snapshot.relationships],
  );
  const threadsGrouped = useMemo(
    () => groupPlotThreadsByStatus(snapshot.threads, chronologyCtx),
    [chronologyCtx, snapshot.threads],
  );

  const isGroupExpanded = (groupKey: string, defaultOpen: boolean) => {
    if (expandedGroups.has(`open:${groupKey}`)) return true;
    if (expandedGroups.has(`close:${groupKey}`)) return false;
    return defaultOpen;
  };

  const toggleGroup = (groupKey: string, currentlyOpen: boolean) => {
    setExpandedGroups(prev => {
      const next = new Set(prev);
      next.delete(`open:${groupKey}`);
      next.delete(`close:${groupKey}`);
      next.add(currentlyOpen ? `close:${groupKey}` : `open:${groupKey}`);
      return next;
    });
  };

  const characterEntities = useMemo(
    () => snapshot.entities.filter(e => e.type === 'character'),
    [snapshot.entities],
  );

  // 1. 实体分类视图
  if (tab === 'entities') {
    const visibleGroups = entityTypeFilter === 'all'
      ? entityGroups
      : entityGroups.filter(g => g.type === entityTypeFilter);

    return (
      <div>
        <div className="py-3 border-b border-stone-100 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setEntityTypeFilter('all')}
              className={`px-2.5 py-1 rounded-full text-xs border ${entityTypeFilter === 'all' ? 'bg-rose-50 text-rose-700 border-rose-200 font-medium' : 'bg-white text-stone-600 border-stone-200 hover:bg-stone-50'}`}
            >
              全部 ({snapshot.entities.length})
            </button>
            {ENTITY_TYPE_ORDER.map(type => {
              const group = entityGroups.find(g => g.type === type);
              if (!group) return null;
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => setEntityTypeFilter(type)}
                  className={`px-2.5 py-1 rounded-full text-xs border ${entityTypeFilter === type ? 'bg-rose-50 text-rose-700 border-rose-200 font-medium' : 'bg-white text-stone-600 border-stone-200 hover:bg-stone-50'}`}
                >
                  {ENTITY_TYPE_LABELS[type]} ({group.items.length})
                </button>
              );
            })}
          </div>
          <button type="button" onClick={onCreateEntity} className="btn-primary text-xs">
            <Plus size={13} /> 新建实体
          </button>
        </div>

        {!visibleGroups.length && <p className="py-12 text-center text-sm text-stone-400">暂无符合条件的实体</p>}

        <div className="divide-y divide-stone-100">
          {visibleGroups.map(group => {
            const open = isGroupExpanded(`ent:${group.type}`, true);
            return (
              <div key={group.type} className="py-4">
                <button
                  type="button"
                  onClick={() => toggleGroup(`ent:${group.type}`, open)}
                  className="flex items-center gap-2 text-xs font-semibold text-stone-700 hover:text-stone-950 mb-3"
                >
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <span>{group.label}</span>
                  <span className="font-mono text-stone-400">({group.items.length})</span>
                </button>
                {open && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {group.items.map(({ entity, counts, firstChapterNumber }) => {
                      const notes = entity.type === 'character' && Array.isArray(entity.profile?.relations)
                        ? entity.profile.relations
                        : [];
                      return (
                        <div key={entity.id} className="p-3 rounded-lg border border-stone-200/80 bg-stone-50/40 hover:bg-white transition-colors">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="text-sm font-medium text-stone-900">{entity.canonicalName}</h3>
                                {firstChapterNumber !== undefined && (
                                  <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-600 text-[10px]">
                                    第{firstChapterNumber}{chapterUnit}初登场
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-stone-500 mt-1">
                                别名：{entity.aliases.join('、') || '无'}
                              </p>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                title="搜此实体相关记忆"
                                onClick={() => onSearchEntity(entity.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] text-rose-700 hover:bg-rose-50"
                              >
                                <Search size={12} /> 关联 {counts.total}
                              </button>
                              <button
                                type="button"
                                title="编辑实体"
                                onClick={() => onEditEntity(entity)}
                                className="p-1 text-stone-500 hover:text-stone-900"
                              >
                                <Pencil size={13} />
                              </button>
                            </div>
                          </div>
                          {counts.total > 0 && (
                            <p className="text-[11px] text-stone-400 mt-1.5">
                              事实 {counts.facts} · 事件 {counts.events} · 状态 {counts.states} · 认知 {counts.knowledge} · 关系 {counts.relationships}
                            </p>
                          )}
                          {notes.length > 0 && (
                            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-stone-200/60">
                              <p className="text-[11px] text-stone-500 truncate">
                                作者笔记：{notes.map((n: { name?: string; type?: string }) => `${n.name ?? '未命名'}（${n.type ?? '未分类'}）`).join('；')}
                              </p>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => onImportAuthorRelations(entity.id)}
                                className="btn-ghost text-[11px] px-2 py-0.5 gap-1 shrink-0 bg-white"
                              >
                                <FileInput size={11} /> 导入关系
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // 2. 正典事实：按主体实体分类 + 时间线排序
  if (tab === 'facts') {
    const filteredGroups = factGroups
      .filter(g => factEntityFilter === 'all' || g.entityId === factEntityFilter)
      .map(g => ({
        ...g,
        items: g.items.filter(item => factImportanceFilter === 'all' || item.fact.importance === factImportanceFilter),
      }))
      .filter(g => g.items.length > 0);
    const forceExpand = factEntityFilter !== 'all' || factImportanceFilter !== 'all';

    return (
      <div>
        <div className="py-3 border-b border-stone-100 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="按主体筛选正典事实"
              value={factEntityFilter}
              onChange={e => setFactEntityFilter(e.target.value)}
              className="field-input text-xs py-1.5"
            >
              <option value="all">全部主体实体 ({factGroups.length})</option>
              {factGroups.map(g => (
                <option key={g.entityId} value={g.entityId}>{g.entityName} ({g.items.length})</option>
              ))}
            </select>
            <div className="flex flex-wrap gap-1">
              {([
                ['all', '全部重要度'],
                ['critical', '核心'],
                ['high', '高'],
                ['normal', '常规'],
                ['low', '低'],
              ] as const).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setFactImportanceFilter(val)}
                  className={`px-2 py-1 rounded text-xs border ${factImportanceFilter === val ? 'bg-rose-50 text-rose-700 border-rose-200 font-medium' : 'bg-white text-stone-500 border-stone-200 hover:bg-stone-50'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <span className="text-xs text-stone-400">按主体实体归类 · 组内按时间轴升序</span>
        </div>

        {!filteredGroups.length && <p className="py-12 text-center text-sm text-stone-400">此分类尚无匹配的正典事实</p>}

        <div className="divide-y divide-stone-100">
          {filteredGroups.map((group, idx) => {
            const open = forceExpand || isGroupExpanded(`fact:${group.entityId}`, idx < 8);
            return (
              <div key={group.entityId} className="py-4">
                <button
                  type="button"
                  onClick={() => toggleGroup(`fact:${group.entityId}`, open)}
                  className="w-full flex items-center justify-between text-left"
                >
                  <div className="flex items-center gap-2">
                    {open ? <ChevronDown size={14} className="text-stone-400" /> : <ChevronRight size={14} className="text-stone-400" />}
                    <h3 className="text-sm font-semibold text-stone-900">{group.entityName}</h3>
                    {group.entityType && (
                      <span className="text-[11px] text-stone-400">{ENTITY_TYPE_LABELS[group.entityType]}</span>
                    )}
                  </div>
                  <span className="text-xs text-stone-500">{group.items.length} 条事实</span>
                </button>
                {open && (
                  <div className="mt-3 ml-2 pl-4 border-l-2 border-stone-200 space-y-3">
                    {group.items.map(({ fact, chronology }) => (
                      <div key={fact.id} className="relative">
                        <span className="absolute -left-[21px] top-1.5 w-2.5 h-2.5 rounded-full bg-rose-400 ring-2 ring-white" />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-600 font-medium">{chronology.timeLabel}</span>
                            {chronology.chapterBadge && chronology.chapterBadge !== chronology.timeLabel && (
                              <span className="px-1.5 py-0.5 rounded bg-stone-50 border border-stone-200 text-stone-500">{chronology.chapterBadge}</span>
                            )}
                            <span className="font-medium text-stone-800">{fact.predicate}</span>
                          </div>
                          <span className={`px-1.5 py-0.5 rounded border text-[10px] ${IMPORTANCE_CLASS[fact.importance] ?? ''}`}>
                            {fact.importance} · {fact.status}
                          </span>
                        </div>
                        <p className="text-sm text-stone-700 mt-1">
                          {fact.objectEntityId ? names.get(fact.objectEntityId) ?? fact.objectEntityId : fact.objectValue}
                        </p>
                        <div className="flex flex-wrap gap-3 mt-1.5">{sourceButtons(fact.id, fact.sourceIds)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // 3. 事件：按分卷归类 + 组内时间线（含单卷超 40 条折叠渲染）
  if (tab === 'events') {
    const filteredGroups = eventGroups
      .filter(g => eventVolumeFilter === 'all' || g.volumeId === eventVolumeFilter)
      .map(g => ({
        ...g,
        items: eventEntityFilter === 'all'
          ? g.items
          : g.items.filter(({ event }) => event.participantEntityIds.includes(eventEntityFilter) || event.locationEntityId === eventEntityFilter),
      }))
      .filter(g => g.items.length > 0);
    const forceExpand = eventVolumeFilter !== 'all' || eventEntityFilter !== 'all';

    return (
      <div>
        <div className="py-3 border-b border-stone-100 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="按卷筛选事件"
              value={eventVolumeFilter}
              onChange={e => setEventVolumeFilter(e.target.value)}
              className="field-input text-xs py-1.5"
            >
              <option value="all">全部{volumeUnit} ({eventGroups.length})</option>
              {eventGroups.map(g => (
                <option key={g.volumeId} value={g.volumeId}>{g.volumeLabel} ({g.items.length})</option>
              ))}
            </select>
            <select
              aria-label="按涉及实体筛选事件"
              value={eventEntityFilter}
              onChange={e => setEventEntityFilter(e.target.value)}
              className="field-input text-xs py-1.5"
            >
              <option value="all">全部涉及实体</option>
              {snapshot.entities.map(ent => (
                <option key={ent.id} value={ent.id}>{ent.canonicalName}</option>
              ))}
            </select>
          </div>
          <span className="text-xs text-stone-400">按{volumeUnit}归类 · 组内按故事时间线排列</span>
        </div>

        {!filteredGroups.length && <p className="py-12 text-center text-sm text-stone-400">暂无匹配的事件记录</p>}

        <div className="divide-y divide-stone-100">
          {filteredGroups.map((group, idx) => {
            const open = forceExpand || isGroupExpanded(`ev:${group.volumeId}`, idx < 2);
            const limit = expandedVolumeLimits[group.volumeId] ?? 40;
            const visibleItems = group.items.slice(0, limit);
            return (
              <div key={group.volumeId} className="py-4">
                <button
                  type="button"
                  onClick={() => toggleGroup(`ev:${group.volumeId}`, open)}
                  className="w-full flex items-center justify-between text-left"
                >
                  <div className="flex items-center gap-2">
                    {open ? <ChevronDown size={14} className="text-stone-400" /> : <ChevronRight size={14} className="text-stone-400" />}
                    <h3 className="text-sm font-semibold text-stone-900">{group.volumeLabel}</h3>
                  </div>
                  <span className="text-xs text-stone-500">{group.items.length} 条事件</span>
                </button>
                {open && (
                  <div className="mt-3 ml-2 pl-4 border-l-2 border-stone-200 space-y-3.5">
                    {visibleItems.map(({ event, chronology }) => (
                      <div key={event.id} className="relative">
                        <span className="absolute -left-[21px] top-1.5 w-2.5 h-2.5 rounded-full bg-amber-400 ring-2 ring-white" />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-sm font-medium text-stone-900">{event.title}</h4>
                          <div className="flex items-center gap-1.5 text-xs">
                            {chronology.chapterBadge && (
                              <span className="px-1.5 py-0.5 rounded bg-stone-50 border border-stone-200 text-stone-600">{chronology.chapterBadge}</span>
                            )}
                            <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-600">{chronology.timeLabel}</span>
                          </div>
                        </div>
                        <p className="text-sm text-stone-600 mt-1">{event.summary}</p>
                        {(event.participantEntityIds.length > 0 || event.locationEntityId) && (
                          <p className="text-xs text-stone-400 mt-1">
                            {event.participantEntityIds.map(id => names.get(id) ?? id).join('、')}
                            {event.locationEntityId ? ` · 地点：${names.get(event.locationEntityId) ?? event.locationEntityId}` : ''}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-3 mt-1.5">{sourceButtons(event.id, event.sourceIds)}</div>
                      </div>
                    ))}
                    {group.items.length > visibleItems.length && (
                      <div className="pt-1 flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setExpandedVolumeLimits(prev => ({ ...prev, [group.volumeId]: limit + 50 }))}
                          className="btn-ghost text-xs"
                        >
                          展开更多（剩余 {group.items.length - visibleItems.length} 条）
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedVolumeLimits(prev => ({ ...prev, [group.volumeId]: group.items.length }))}
                          className="btn-ghost text-xs"
                        >
                          显示全部 {group.items.length} 条
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // 4. 人物状态：按角色分类 + 组内垂直时间线（标出最新状态）
  if (tab === 'states') {
    const filteredGroups = stateCharFilter === 'all'
      ? stateGroups
      : stateGroups.filter(g => g.characterEntityId === stateCharFilter);
    const forceExpand = stateCharFilter !== 'all';
    const normalizedCount = stateGroups.reduce(
      (sum, group) => sum + group.items.filter(item => item.chronology.orderNormalized).length,
      0,
    );

    return (
      <div>
        <div className="py-3 border-b border-stone-100 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <select
              aria-label="按角色筛选状态"
              value={stateCharFilter}
              onChange={e => setStateCharFilter(e.target.value)}
              className="field-input text-xs py-1.5"
            >
              <option value="all">全部角色 ({stateGroups.length})</option>
              {stateGroups.map(g => (
                <option key={g.characterEntityId} value={g.characterEntityId}>{g.characterName} ({g.items.length})</option>
              ))}
            </select>
            <span className="text-xs text-stone-400">按角色归类 · 组内按时间线升序演进（主线末条为当前最新）</span>
          </div>
          {normalizedCount > 0 && onRepairStoryOrders && (
            <div className="px-3 py-2 rounded bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
              <span>
                检测到 {normalizedCount} 条人物状态的历史故事序值异常（如日期编码），当前已自动按来源{chapterUnit}号校正时间线顺序。
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void onRepairStoryOrders()}
                className="btn-ghost text-xs bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 shrink-0"
              >
                永久写入校准
              </button>
            </div>
          )}
        </div>

        {!filteredGroups.length && <p className="py-12 text-center text-sm text-stone-400">暂无匹配的人物状态记录</p>}

        <div className="divide-y divide-stone-100">
          {filteredGroups.map((group, idx) => {
            const open = forceExpand || isGroupExpanded(`st:${group.characterEntityId}`, idx < 4);
            const latest = group.latest;
            const latestSummary = latest
              ? [latest.state.physicalCondition, latest.state.emotionalCondition, latest.state.currentGoals.join('、')].filter(Boolean).join('；')
              : '';
            return (
              <div key={group.characterEntityId} className="py-4">
                <button
                  type="button"
                  onClick={() => toggleGroup(`st:${group.characterEntityId}`, open)}
                  className="w-full flex flex-wrap items-center justify-between gap-2 text-left"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {open ? <ChevronDown size={14} className="text-stone-400 shrink-0" /> : <ChevronRight size={14} className="text-stone-400 shrink-0" />}
                    <h3 className="text-sm font-semibold text-stone-900">{group.characterName}</h3>
                    <span className="text-xs text-stone-400 shrink-0">({group.items.length} 个状态节点)</span>
                  </div>
                  {latest && (
                    <span className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                      最新：{latest.chronology.chapterBadge ?? latest.chronology.timeLabel}
                    </span>
                  )}
                </button>
                {!open && latestSummary && (
                  <p className="mt-1.5 ml-6 text-xs text-stone-500 line-clamp-2">当前状态：{latestSummary}</p>
                )}
                {open && (
                  <div className="mt-3 ml-2 pl-4 border-l-2 border-stone-200 space-y-3.5">
                    {group.items.map(({ state, chronology }) => {
                      const isLatest = group.latest?.state.id === state.id;
                      return (
                        <div key={state.id} className="relative">
                          <span className={`absolute -left-[21px] top-1.5 w-2.5 h-2.5 rounded-full ring-2 ring-white ${isLatest ? 'bg-emerald-500' : 'bg-stone-300'}`} />
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              {chronology.chapterBadge && (
                                <span className="px-1.5 py-0.5 rounded bg-stone-50 border border-stone-200 text-stone-600 font-medium">{chronology.chapterBadge}</span>
                              )}
                              {chronology.timelineId !== 'main' && (
                                <span className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-700">
                                  时间线：{chronology.timelineId}
                                </span>
                              )}
                              <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-700">{chronology.timeLabel}</span>
                              {state.locationEntityId && (
                                <span className="text-stone-500">地点：{names.get(state.locationEntityId) ?? state.locationEntityId}</span>
                              )}
                            </div>
                            {isLatest && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-medium">
                                当前最新
                              </span>
                            )}
                          </div>
                          <p className="text-sm text-stone-700 mt-1 leading-relaxed">
                            {[
                              state.physicalCondition ? `身体：${state.physicalCondition}` : '',
                              state.emotionalCondition ? `情绪：${state.emotionalCondition}` : '',
                              state.currentGoals.length ? `目标：${state.currentGoals.join('、')}` : '',
                              state.inventoryEntityIds.length ? `持有：${state.inventoryEntityIds.map(id => names.get(id) ?? id).join('、')}` : '',
                            ].filter(Boolean).join(' ｜ ') || '未记录状态说明'}
                          </p>
                          <div className="flex flex-wrap gap-3 mt-1.5">{sourceButtons(state.id, state.sourceIds)}</div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // 5. 人物认知：保留时刻查询 + 按角色分组时间线显示
  if (tab === 'knowledge') {
    const queryGroups = knowledgeResult
      ? groupKnowledgeByCharacter(knowledgeResult.records, entitiesById, factsById, eventsById, chronologyCtx)
      : knowledgeGroups;

    return (
      <div>
        <div className="py-3 border-b border-stone-100 flex flex-wrap items-end gap-3">
          <label className="text-xs text-stone-600">
            <span className="block mb-1">角色</span>
            <select
              value={knowledgeCharacterId}
              onChange={e => onChangeKnowledgeCharacter(e.target.value)}
              className="border border-stone-300 rounded px-2 py-1.5 bg-white"
            >
              <option value="">全部角色</option>
              {characterEntities.map(ent => (
                <option key={ent.id} value={ent.id}>{ent.canonicalName}</option>
              ))}
            </select>
          </label>
          <label className="text-xs text-stone-600">
            <span className="block mb-1">main 故事序值</span>
            <input
              type="number"
              value={knowledgeOrder}
              onChange={e => onChangeKnowledgeOrder(Number(e.target.value))}
              className="w-28 border border-stone-300 rounded px-2 py-1.5"
            />
          </label>
          <button type="button" disabled={!knowledgeCharacterId} onClick={onQueryKnowledge} className="btn-ghost text-xs">
            查询此刻所知
          </button>
          {knowledgeResult && (
            <span className="text-xs text-stone-500">
              {knowledgeResult.records.length} 条{knowledgeResult.warning ? ` · ${knowledgeResult.warning}` : ''}
            </span>
          )}
        </div>

        {!queryGroups.length && <p className="py-12 text-center text-sm text-stone-400">暂无认知记录</p>}

        <div className="divide-y divide-stone-100">
          {queryGroups.map(group => (
            <div key={group.characterEntityId} className="py-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold text-stone-900">{group.characterName}</h3>
                <span className="text-xs text-stone-400">{group.items.length} 条认知</span>
              </div>
              <div className="ml-2 pl-4 border-l-2 border-stone-200 space-y-3">
                {group.items.map(({ record, chronology, targetSummary }) => (
                  <div key={record.id} className="relative">
                    <span className="absolute -left-[21px] top-1.5 w-2.5 h-2.5 rounded-full bg-indigo-400 ring-2 ring-white" />
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-600">{chronology.timeLabel}</span>
                      <span className="text-stone-500">{record.knowledgeStatus} · 置信度 {Math.round(record.confidence * 100)}%</span>
                    </div>
                    <p className="text-sm text-stone-800 mt-1">{targetSummary}</p>
                    <div className="flex flex-wrap gap-3 mt-1.5">{sourceButtons(record.id, record.sourceIds)}</div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 6. 人物关系：按人物对归并 + 双向最新状态 + 时间线演进 + 一键去重归并
  if (tab === 'relationships') {
    const filteredGroups = relCharFilter === 'all'
      ? relationshipGroups
      : relationshipGroups.filter(g => g.entityAId === relCharFilter || g.entityBId === relCharFilter);
    const totalDuplicates = relationshipGroups.reduce((sum, g) => sum + g.duplicateDirectionCount, 0);
    const forceExpand = relCharFilter !== 'all';

    return (
      <div>
        <div className="py-3 border-b border-stone-100 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="按人物筛选关系"
                value={relCharFilter}
                onChange={e => setRelCharFilter(e.target.value)}
                className="field-input text-xs py-1.5"
              >
                <option value="all">全部人物对 ({relationshipGroups.length} 对)</option>
                {characterEntities.map(ent => (
                  <option key={ent.id} value={ent.id}>{ent.canonicalName}</option>
                ))}
              </select>
              <span className="text-xs text-stone-400">同对人物的关系演进已收拢在同一卡片内，按时间线排列</span>
            </div>
            {totalDuplicates > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onConsolidateAllRelationships()}
                className="btn-primary text-xs"
              >
                <GitMerge size={13} /> 一键归并重复关系（{totalDuplicates} 条）
              </button>
            )}
          </div>
          {totalDuplicates > 0 && (
            <div className="px-3 py-2 rounded bg-amber-50 border border-amber-200 text-xs text-amber-900">
              检测到同方向存在 {totalDuplicates} 条早期离散关系记录。点击上方「一键归并重复关系」可将其收拢为时间线演进事件，写作上下文将不再塞入多条旧关系（保留所有历史原文与节点）。
            </div>
          )}
        </div>

        {!filteredGroups.length && <p className="py-12 text-center text-sm text-stone-400">暂无匹配的人物关系记录</p>}

        <div className="divide-y divide-stone-100">
          {filteredGroups.map((group, idx) => {
            const open = forceExpand || isGroupExpanded(`rel:${group.pairKey}`, idx < 8);
            return (
              <div key={group.pairKey} className="py-4">
                <button
                  type="button"
                  onClick={() => toggleGroup(`rel:${group.pairKey}`, open)}
                  className="w-full flex flex-wrap items-center justify-between gap-2 text-left"
                >
                  <div className="flex items-center gap-2">
                    {open ? <ChevronDown size={14} className="text-stone-400" /> : <ChevronRight size={14} className="text-stone-400" />}
                    <h3 className="text-sm font-semibold text-stone-900">{group.entityAName} ↔ {group.entityBName}</h3>
                    {group.duplicateDirectionCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px]">
                        含 {group.duplicateDirectionCount} 条可归并重复
                      </span>
                    )}
                  </div>
                  <span className="text-xs text-stone-500">{group.timeline.length} 个阶段节点</span>
                </button>

                {/* 始终在卡片头部展示当前各向最新关系，方便写作一眼参考 */}
                <div className="mt-2 ml-6 flex flex-wrap gap-2">
                  {group.latestByDirection.map(dir => (
                    <div
                      key={`${dir.fromEntityId}->${dir.toEntityId}`}
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-50/70 border border-emerald-200/80 text-xs text-stone-800"
                    >
                      <span className="inline-block px-1.5 py-0.5 mr-1.5 rounded bg-emerald-600 text-white text-[10px] font-medium">当前</span>
                      <strong>{dir.fromName} → {dir.toName}</strong>：{dir.relationType}
                      {dir.stage ? ` · ${dir.stage}` : ''}
                      {dir.strength !== undefined ? `（强度 ${dir.strength}）` : ''}
                    </div>
                  ))}
                </div>

                {open && (
                  <div className="mt-3 ml-2 pl-4 border-l-2 border-stone-200 space-y-3">
                    {group.timeline.map(node => (
                      <div key={node.key} className="relative">
                        <span className="absolute -left-[21px] top-1.5 w-2.5 h-2.5 rounded-full bg-rose-400 ring-2 ring-white" />
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {node.chronology.chapterBadge && (
                              <span className="px-1.5 py-0.5 rounded bg-stone-50 border border-stone-200 text-stone-600 font-medium">{node.chronology.chapterBadge}</span>
                            )}
                            <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-700">{node.chronology.timeLabel}</span>
                            <span className="font-medium text-stone-800">{node.fromName} → {node.toName}</span>
                          </div>
                          <span className="text-stone-400">{node.status}</span>
                        </div>
                        <p className="text-sm text-stone-700 mt-1">
                          {node.relationType}
                          {node.stage ? ` · ${node.stage}` : ''}
                          {node.strength !== undefined ? ` · 辅助强度 ${node.strength}` : ''}
                        </p>
                        {node.sourceIds.length > 0 && (
                          <div className="flex flex-wrap gap-3 mt-1.5">{sourceButtons(node.relationshipId, node.sourceIds)}</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // 7. 伏笔：统计总数/未回收/已回收 + 状态分组 + 标记回收时间 + AI 梳理
  const { stats, active, resolved, abandoned } = threadsGrouped;
  const filterThreads = <T extends { thread: PlotThread }>(list: T[]) =>
    list.filter(({ thread }) => threadTypeFilter === 'all' || thread.type === threadTypeFilter);

  const visibleSections: Array<{ key: string; title: string; items: typeof active; defaultOpen: boolean }> = [];
  if (threadStatusFilter === 'all' || threadStatusFilter === 'active' || threadStatusFilter === 'open' || threadStatusFilter === 'developing') {
    const activeItems = filterThreads(active).filter(({ thread }) =>
      threadStatusFilter === 'open' ? thread.status === 'open'
        : threadStatusFilter === 'developing' ? thread.status === 'developing'
          : true);
    if (activeItems.length > 0) {
      visibleSections.push({
        key: 'active',
        title: `未回收 / 推进中（${activeItems.length}）`,
        items: activeItems,
        defaultOpen: true,
      });
    }
  }
  if (threadStatusFilter === 'all' || threadStatusFilter === 'resolved') {
    const resolvedItems = filterThreads(resolved);
    if (resolvedItems.length > 0) {
      visibleSections.push({
        key: 'resolved',
        title: `已回收伏笔（${resolvedItems.length}）`,
        items: resolvedItems,
        defaultOpen: threadStatusFilter === 'resolved' || active.length === 0,
      });
    }
  }
  if (threadStatusFilter === 'all' || threadStatusFilter === 'abandoned') {
    const abandonedItems = filterThreads(abandoned);
    if (abandonedItems.length > 0) {
      visibleSections.push({
        key: 'abandoned',
        title: `已废弃（${abandonedItems.length}）`,
        items: abandonedItems,
        defaultOpen: threadStatusFilter === 'abandoned',
      });
    }
  }

  const startResolveInline = (thread: PlotThread) => {
    setResolvingThreadId(thread.id);
    setResolveChapterInput(thread.payoffAt?.order ? String(thread.payoffAt.order) : '');
    setResolveLabelInput(thread.payoffAt?.label ?? '');
    setResolveNoteInput('');
  };

  const confirmResolveInline = async (thread: PlotThread) => {
    const parsedNum = Number(resolveChapterInput);
    const hasOrder = Number.isInteger(parsedNum) && parsedNum > 0;
    const label = resolveLabelInput.trim() || (hasOrder ? `第${parsedNum}${chapterUnit}回收` : '已回收');
    await onUpdateThreadStatus(thread.id, {
      status: 'resolved',
      payoffAt: { timelineId: 'main', order: hasOrder ? parsedNum : thread.introducedAt.order, label },
      ...(resolveNoteInput.trim() ? { descriptionAppend: `【回收记录】${resolveNoteInput.trim()}` } : {}),
    });
    setResolvingThreadId(null);
  };

  return (
    <div>
      <div className="py-3 border-b border-stone-100 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {([
              ['all', `全部 ${stats.total}`],
              ['open', `未开坑/待收 ${stats.open}`],
              ['developing', `推进中 ${stats.developing}`],
              ['resolved', `已回收 ${stats.resolved}`],
              ['abandoned', `已废弃 ${stats.abandoned}`],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setThreadStatusFilter(val)}
                className={`px-2.5 py-1 rounded-full text-xs border ${threadStatusFilter === val ? 'bg-rose-50 text-rose-700 border-rose-200 font-medium' : 'bg-white text-stone-600 border-stone-200 hover:bg-stone-50'}`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="筛选伏笔类型"
              value={threadTypeFilter}
              onChange={e => setThreadTypeFilter(e.target.value as 'all' | PlotThread['type'])}
              className="field-input text-xs py-1.5"
            >
              <option value="all">全部类型</option>
              <option value="foreshadowing">伏笔</option>
              <option value="promise">约定/承诺</option>
              <option value="mystery">谜团</option>
            </select>
            <button
              type="button"
              disabled={busy || stats.active === 0}
              onClick={onOpenReconcile}
              className="btn-primary text-xs"
            >
              <Sparkles size={13} /> AI 梳理回收与重复
            </button>
          </div>
        </div>
        <p className="text-xs text-stone-500">
          未回收 {stats.active} 条（含推进中 {stats.developing} 条） · 已回收 {stats.resolved} 条 · 已废弃 {stats.abandoned} 条。已回收伏笔会明确标注回收时间，不再混入待回收列表。
        </p>
      </div>

      {visibleSections.length === 0 && <p className="py-12 text-center text-sm text-stone-400">此分类尚无伏笔记录</p>}

      <div className="divide-y divide-stone-100">
        {visibleSections.map(section => {
          const open = isGroupExpanded(`thread:${section.key}`, section.defaultOpen);
          return (
            <div key={section.key} className="py-4">
              <button
                type="button"
                onClick={() => toggleGroup(`thread:${section.key}`, open)}
                className="w-full flex items-center justify-between text-left mb-3"
              >
                <div className="flex items-center gap-2">
                  {open ? <ChevronDown size={14} className="text-stone-400" /> : <ChevronRight size={14} className="text-stone-400" />}
                  <h3 className="text-sm font-semibold text-stone-900">{section.title}</h3>
                </div>
                <span className="text-xs text-stone-400">按时间线升序</span>
              </button>
              {open && (
                <div className="space-y-3">
                  {section.items.map(({ thread, introducedChronology, payoffChronology }) => {
                    const badge = THREAD_STATUS_BADGE[thread.status];
                    const isResolving = resolvingThreadId === thread.id;
                    return (
                      <div key={thread.id} className="p-3.5 rounded-lg border border-stone-200/80 bg-white space-y-2">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <h4 className="text-sm font-medium text-stone-900">{thread.title}</h4>
                              <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-600 text-[10px]">
                                {THREAD_TYPE_LABELS[thread.type]}
                              </span>
                              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-medium ${badge.className}`}>
                                {badge.label}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="px-1.5 py-0.5 rounded bg-stone-50 border border-stone-200 text-stone-600">
                                埋设于 {introducedChronology.chapterBadge ? `${introducedChronology.chapterBadge} · ` : ''}{introducedChronology.timeLabel}
                              </span>
                              {thread.status === 'resolved' && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-medium">
                                  ✓ 已回收于 {payoffChronology?.timeLabel ?? thread.payoffAt?.label ?? '已标注'}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            {(thread.status === 'open' || thread.status === 'developing') ? (
                              <>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => startResolveInline(thread)}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200"
                                >
                                  <Check size={12} /> 标记回收
                                </button>
                                {thread.status === 'open' && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void onUpdateThreadStatus(thread.id, { status: 'developing' })}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs bg-sky-50 text-sky-700 hover:bg-sky-100 border border-sky-200"
                                  >
                                    <Layers size={12} /> 推进中
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void onUpdateThreadStatus(thread.id, { status: 'abandoned' })}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-stone-500 hover:bg-stone-100 border border-stone-200"
                                >
                                  <X size={12} /> 废弃
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void onUpdateThreadStatus(thread.id, { status: 'open' })}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-stone-600 hover:bg-stone-100 border border-stone-200"
                              >
                                <RotateCcw size={12} /> 重新打开
                              </button>
                            )}
                          </div>
                        </div>

                        <p className="text-sm text-stone-600 leading-relaxed whitespace-pre-wrap">{thread.description}</p>
                        {thread.expectedPayoff && thread.status !== 'resolved' && (
                          <p className="text-xs text-stone-500">预期回收：{thread.expectedPayoff}</p>
                        )}

                        {isResolving && (
                          <div className="p-3 rounded-lg bg-emerald-50/60 border border-emerald-200 space-y-2 text-xs">
                            <p className="font-medium text-emerald-900">记录伏笔回收时间点</p>
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <input
                                type="number"
                                min={1}
                                value={resolveChapterInput}
                                onChange={e => setResolveChapterInput(e.target.value)}
                                placeholder={`回收${chapterUnit}号（如 45）`}
                                className="border border-stone-300 rounded px-2.5 py-1.5 bg-white"
                              />
                              <input
                                value={resolveLabelInput}
                                onChange={e => setResolveLabelInput(e.target.value)}
                                placeholder="回收时刻标签（如 第45章·车站重逢）"
                                className="border border-stone-300 rounded px-2.5 py-1.5 bg-white"
                              />
                              <input
                                value={resolveNoteInput}
                                onChange={e => setResolveNoteInput(e.target.value)}
                                placeholder="回收经过补充说明（可选）"
                                className="border border-stone-300 rounded px-2.5 py-1.5 bg-white"
                              />
                            </div>
                            <div className="flex justify-end gap-2">
                              <button type="button" onClick={() => setResolvingThreadId(null)} className="btn-ghost text-xs">取消</button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void confirmResolveInline(thread)}
                                className="btn-primary text-xs"
                              >
                                <Check size={12} /> 确认已回收
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="flex flex-wrap gap-3 pt-1">
                          {sourceButtons(thread.id, thread.sourceIds)}
                          {thread.payoffSourceIds.length > 0 && (
                            <span className="text-xs text-emerald-700 flex items-center gap-2">
                              回收依据：{sourceButtons(`${thread.id}:payoff`, thread.payoffSourceIds)}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
