import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, ExternalLink, Loader2, Search, X } from 'lucide-react';
import type { SourceExcerpt } from '../v2-types';
import type { MemoryCenterSnapshot } from '../services/memory-service';
import { retrievalService, type ScoredExcerpt } from '../services/retrieval-service';
import {
  ENTITY_TYPE_LABELS,
  searchMemorySnapshot,
  type MemoryChronologyContext,
} from '../utils/memory-organizer';

type SearchScope =
  | 'all'
  | 'entities'
  | 'facts'
  | 'events'
  | 'states'
  | 'knowledge'
  | 'relationships'
  | 'threads'
  | 'excerpts';

export interface MemorySearchPanelProps {
  projectId: string;
  snapshot: MemoryCenterSnapshot;
  chronologyCtx: MemoryChronologyContext;
  names: Map<string, string>;
  initialQuery?: string;
  initialEntityId?: string;
  sourceButtons: (recordId: string, explicit?: string[]) => React.ReactNode;
  onOpenExcerpt: (excerpt: SourceExcerpt) => void;
}

export default function MemorySearchPanel({
  projectId,
  snapshot,
  chronologyCtx,
  names,
  initialQuery = '',
  initialEntityId = '',
  sourceButtons,
  onOpenExcerpt,
}: MemorySearchPanelProps) {
  const [query, setQuery] = useState(initialQuery);
  const [entityId, setEntityId] = useState(initialEntityId);
  const [scope, setScope] = useState<SearchScope>('all');
  const [excerpts, setExcerpts] = useState<ScoredExcerpt[]>([]);
  const [searchingExcerpts, setSearchingExcerpts] = useState(false);

  useEffect(() => {
    setQuery(initialQuery);
  }, [initialQuery]);

  useEffect(() => {
    setEntityId(initialEntityId);
  }, [initialEntityId]);

  const entitiesById = useMemo(
    () => new Map(snapshot.entities.map(ent => [ent.id, ent])),
    [snapshot.entities],
  );

  const hasFilter = query.trim().length > 0 || entityId.length > 0;

  const memoryHits = useMemo(() => {
    if (!hasFilter) {
      return {
        total: 0,
        entities: [],
        facts: [],
        events: [],
        states: [],
        knowledge: [],
        relationships: [],
        threads: [],
      };
    }
    return searchMemorySnapshot(snapshot, query, {
      entityId: entityId || undefined,
      ctx: chronologyCtx,
    });
  }, [chronologyCtx, entityId, hasFilter, query, snapshot]);

  useEffect(() => {
    const trimmed = query.trim();
    const entityName = entityId ? entitiesById.get(entityId)?.canonicalName : undefined;
    const effectiveQuery = trimmed || entityName || '';
    if (!effectiveQuery) {
      setExcerpts([]);
      setSearchingExcerpts(false);
      return;
    }

    let cancelled = false;
    setSearchingExcerpts(true);
    const timer = window.setTimeout(() => {
      void retrievalService.searchExcerpts({
        projectId,
        query: effectiveQuery,
        limit: 20,
        entityIds: entityId ? [entityId] : undefined,
      })
        .then(hits => {
          if (!cancelled) setExcerpts(hits);
        })
        .catch(() => {
          if (!cancelled) setExcerpts([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingExcerpts(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [entitiesById, entityId, projectId, query]);

  const scopeCounts: Array<{ id: SearchScope; label: string; count: number }> = [
    { id: 'all', label: '全部', count: memoryHits.total + excerpts.length },
    { id: 'entities', label: '实体', count: memoryHits.entities.length },
    { id: 'facts', label: '正典事实', count: memoryHits.facts.length },
    { id: 'events', label: '事件', count: memoryHits.events.length },
    { id: 'states', label: '人物状态', count: memoryHits.states.length },
    { id: 'knowledge', label: '认知', count: memoryHits.knowledge.length },
    { id: 'relationships', label: '关系', count: memoryHits.relationships.length },
    { id: 'threads', label: '伏笔', count: memoryHits.threads.length },
    { id: 'excerpts', label: '正文原文', count: excerpts.length },
  ];

  const showSection = (id: Exclude<SearchScope, 'all'>) => scope === 'all' || scope === id;

  return (
    <div className="space-y-4 py-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-56">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
          <input
            type="search"
            aria-label="搜索全部记忆与正文"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="搜索角色名、别名、道具、伏笔关键词或正文台词（支持多词空格组合）…"
            className="w-full field-input pl-8 pr-8 text-xs py-2"
          />
          {query && (
            <button
              type="button"
              title="清空关键词"
              onClick={() => setQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-700"
            >
              <X size={13} />
            </button>
          )}
        </div>
        <select
          aria-label="按实体联动过滤"
          value={entityId}
          onChange={e => setEntityId(e.target.value)}
          className="field-input text-xs py-2 max-w-52"
        >
          <option value="">不限关联实体</option>
          {snapshot.entities.map(ent => (
            <option key={ent.id} value={ent.id}>
              {ent.canonicalName}（{ENTITY_TYPE_LABELS[ent.type]}）
            </option>
          ))}
        </select>
        {hasFilter && (
          <button
            type="button"
            onClick={() => { setQuery(''); setEntityId(''); setScope('all'); }}
            className="btn-ghost text-xs"
          >
            重置
          </button>
        )}
      </div>

      {hasFilter && (
        <div className="flex flex-wrap items-center gap-1.5 pb-2 border-b border-stone-100">
          {scopeCounts.map(item => (
            <button
              key={item.id}
              type="button"
              onClick={() => setScope(item.id)}
              className={`px-2.5 py-1 rounded-full text-xs border ${scope === item.id ? 'bg-rose-50 text-rose-700 border-rose-200 font-medium' : 'bg-white text-stone-600 border-stone-200 hover:bg-stone-50'}`}
            >
              {item.label} <span className="font-mono text-[11px]">{item.count}</span>
            </button>
          ))}
          {searchingExcerpts && (
            <span className="inline-flex items-center gap-1 text-xs text-stone-400 ml-2">
              <Loader2 size={12} className="animate-spin" /> 检索正文…
            </span>
          )}
        </div>
      )}

      {!hasFilter ? (
        <div className="py-12 text-center text-sm text-stone-400 space-y-1">
          <p>输入关键词或选择关联实体，即可跨实体、事实、事件、状态、认知、关系、伏笔与全书正文即时检索。</p>
          <p className="text-xs">提示：多关键词可用空格隔开（例如“真帆 电影”），也会自动匹配实体别名。</p>
        </div>
      ) : memoryHits.total + excerpts.length === 0 && !searchingExcerpts ? (
        <p className="py-12 text-center text-sm text-stone-400">未找到匹配的记忆或正文段落</p>
      ) : (
        <div className="space-y-5">
          {showSection('entities') && memoryHits.entities.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-stone-500">实体（{memoryHits.entities.length}）</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {memoryHits.entities.map(ent => (
                  <div key={ent.id} className="p-3 rounded-lg border border-stone-200 bg-stone-50/40 text-xs flex items-center justify-between gap-2">
                    <div>
                      <strong className="text-sm text-stone-900">{ent.canonicalName}</strong>
                      <span className="ml-2 text-stone-500">{ENTITY_TYPE_LABELS[ent.type]}</span>
                      {ent.aliases.length > 0 && <p className="text-stone-400 mt-0.5">别名：{ent.aliases.join('、')}</p>}
                    </div>
                    <button
                      type="button"
                      onClick={() => setEntityId(ent.id)}
                      className="btn-ghost text-[11px] px-2 py-1 bg-white"
                    >
                      追踪全书足迹
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {showSection('facts') && memoryHits.facts.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-stone-500">正典事实（{memoryHits.facts.length}）</h3>
              <div className="divide-y divide-stone-100 border border-stone-200 rounded-lg px-3.5">
                {memoryHits.facts.map(({ fact, chronology }) => (
                  <div key={fact.id} className="py-3 text-xs space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-stone-900 text-sm">
                        {names.get(fact.subjectEntityId) ?? fact.subjectEntityId} · {fact.predicate}
                      </span>
                      <span className="text-stone-400">{chronology.chapterBadge ?? chronology.timeLabel} · {fact.importance}</span>
                    </div>
                    <p className="text-sm text-stone-600">{fact.objectEntityId ? names.get(fact.objectEntityId) : fact.objectValue}</p>
                    <div className="flex flex-wrap gap-3 pt-1">{sourceButtons(fact.id, fact.sourceIds)}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {showSection('events') && memoryHits.events.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-stone-500">剧情事件（{memoryHits.events.length}）</h3>
              <div className="divide-y divide-stone-100 border border-stone-200 rounded-lg px-3.5">
                {memoryHits.events.map(({ event, chronology }) => (
                  <div key={event.id} className="py-3 text-xs space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-stone-900 text-sm">{event.title}</span>
                      <span className="text-stone-400">{chronology.chapterBadge ? `${chronology.chapterBadge} · ` : ''}{chronology.timeLabel}</span>
                    </div>
                    <p className="text-sm text-stone-600">{event.summary}</p>
                    <div className="flex flex-wrap gap-3 pt-1">{sourceButtons(event.id, event.sourceIds)}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {showSection('states') && memoryHits.states.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-stone-500">人物状态（{memoryHits.states.length}）</h3>
              <div className="divide-y divide-stone-100 border border-stone-200 rounded-lg px-3.5">
                {memoryHits.states.map(({ state, chronology }) => (
                  <div key={state.id} className="py-3 text-xs space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-stone-900 text-sm">{names.get(state.characterEntityId) ?? state.characterEntityId}</span>
                      <span className="text-stone-400">{chronology.chapterBadge ? `${chronology.chapterBadge} · ` : ''}{chronology.timeLabel}</span>
                    </div>
                    <p className="text-sm text-stone-600">
                      {[state.physicalCondition, state.emotionalCondition, state.currentGoals.join('、')].filter(Boolean).join('；') || '未记录'}
                    </p>
                    <div className="flex flex-wrap gap-3 pt-1">{sourceButtons(state.id, state.sourceIds)}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {showSection('knowledge') && memoryHits.knowledge.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-stone-500">人物认知（{memoryHits.knowledge.length}）</h3>
              <div className="divide-y divide-stone-100 border border-stone-200 rounded-lg px-3.5">
                {memoryHits.knowledge.map(({ record, chronology, targetSummary }) => (
                  <div key={record.id} className="py-3 text-xs space-y-1">
                    <div className="flex justify-between gap-2">
                      <span className="font-medium text-stone-900 text-sm">{names.get(record.characterEntityId) ?? record.characterEntityId}</span>
                      <span className="text-stone-400">{chronology.timeLabel} · {record.knowledgeStatus}</span>
                    </div>
                    <p className="text-sm text-stone-600">{targetSummary}</p>
                    <div className="flex flex-wrap gap-3 pt-1">{sourceButtons(record.id, record.sourceIds)}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {showSection('relationships') && memoryHits.relationships.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-stone-500">人物关系（{memoryHits.relationships.length}）</h3>
              <div className="divide-y divide-stone-100 border border-stone-200 rounded-lg px-3.5">
                {memoryHits.relationships.map(rel => (
                  <div key={rel.id} className="py-3 text-xs space-y-1">
                    <div className="flex justify-between gap-2">
                      <span className="font-medium text-stone-900 text-sm">
                        {names.get(rel.fromEntityId) ?? rel.fromEntityId} → {names.get(rel.toEntityId) ?? rel.toEntityId}
                      </span>
                      <span className="text-stone-400">{rel.currentStatus}</span>
                    </div>
                    <p className="text-sm text-stone-600">
                      {rel.relationType} · {rel.currentStage ?? '阶段未记录'}{rel.strength === undefined ? '' : ` · 强度 ${rel.strength}`}
                    </p>
                    <div className="flex flex-wrap gap-3 pt-1">{sourceButtons(rel.id)}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {showSection('threads') && memoryHits.threads.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-stone-500">伏笔线索（{memoryHits.threads.length}）</h3>
              <div className="divide-y divide-stone-100 border border-stone-200 rounded-lg px-3.5">
                {memoryHits.threads.map(({ thread, introducedChronology, payoffChronology }) => (
                  <div key={thread.id} className="py-3 text-xs space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-stone-900 text-sm">{thread.title}</span>
                      <span className="text-stone-500">
                        {thread.status} · 埋设 {introducedChronology.timeLabel}
                        {thread.status === 'resolved' && payoffChronology ? ` → 回收 ${payoffChronology.timeLabel}` : ''}
                      </span>
                    </div>
                    <p className="text-sm text-stone-600">{thread.description}</p>
                    <div className="flex flex-wrap gap-3 pt-1">{sourceButtons(thread.id, thread.sourceIds)}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {showSection('excerpts') && excerpts.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold text-stone-500 flex items-center gap-1.5">
                <BookOpen size={13} /> 正文原文匹配（{excerpts.length}）
              </h3>
              <div className="divide-y divide-stone-100 border border-stone-200 rounded-lg px-3.5">
                {excerpts.map(hit => (
                  <div key={hit.id} className="py-3 text-xs space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-stone-800">{hit.chapterTitle} · 第 {hit.paragraphIndex + 1} 段</span>
                      <button
                        type="button"
                        onClick={() => onOpenExcerpt(hit)}
                        className="inline-flex items-center gap-1 text-rose-700 hover:text-rose-900"
                      >
                        <ExternalLink size={11} /> 查看原文片段
                      </button>
                    </div>
                    <p className="text-sm text-stone-600 leading-relaxed line-clamp-3">{hit.text}</p>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
