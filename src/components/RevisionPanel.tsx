import React, { useEffect, useMemo, useState } from 'react';
import { Project } from '../types';
import { evaluateReaderExperience } from '../generation';
import { ShieldCheck, Eye, Loader2, FileSearch, ChevronDown, Sparkles, Plus, Trash2, Download, Upload, RotateCcw, Check, Wand2, AlertTriangle } from 'lucide-react';
import { useAIActivity } from './AIActivity';
import { useProjectSession, withSavedProject } from '../store/ProjectStoreContext';
import { createAnalysisCandidate, capturePlanningBase, captureWritingBase, saveDraftCandidate } from '../services/ai-candidate-helpers';
import { candidateService } from '../services/candidate-service';
import { taskRunner } from '../services/task-runner';
import { deaiConfigStore, type DeaiScope } from '../services/deai-config-store';
import { deaiPolish, type DeaiPolishMode, type DeaiPolishResult } from '../services/deai-service';
import {
  DEFAULT_BANNED_WORDS_JA,
  DEFAULT_BANNED_WORDS_ZH,
  extractWorldConstraintWords,
} from '../utils/deai-rules';
import {
  cleanLightNovelProse,
  inspectLightNovelProse,
  verifyProseFidelity,
  type CleanProfile,
  type KnownEntityRef,
} from '../utils/ln-prose-guard';
import { db } from '../database/db';
import { computeParagraphDiff } from '../utils/text-diff';
import { promptConfigStore } from '../services/prompt-config-store';
import { usePresetDisplay } from './PresetDisplay';
import ModuleModelPicker from './ModuleModelPicker';

interface Props { project: Project; onNavigate?: (view: string) => void; }

type Phase = 'consistency' | 'reader' | 'deai';

const CATEGORY_LABELS: Record<string, string> = {
  structure: '句式结构',
  preaching: '克制留白',
  emotion: '情绪细节',
  dialogue: '角色对话',
  punctuation: '标点排版',
  custom: '自定义',
};

export default function RevisionPanel({ project, onNavigate }: Props) {
  const { label } = usePresetDisplay();
  const activity = useAIActivity();
  const session = useProjectSession();
  const [phase, setPhase] = useState<Phase>('consistency');
  const [selectedChapterId, setSelectedChapterId] = useState<string>(project.chapters[0]?.id ?? '');
  const [customText, setCustomText] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState('');

  const [scopeKind, setScopeKind] = useState<'project' | 'global'>('project');
  const [configTick, setConfigTick] = useState(0);
  const [bannedInput, setBannedInput] = useState('');
  const [ruleTitle, setRuleTitle] = useState('');
  const [ruleInstruction, setRuleInstruction] = useState('');
  const [configNotice, setConfigNotice] = useState('');
  const [importJson, setImportJson] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [deaiOutcome, setDeaiOutcome] = useState<{
    baseText: string;
    result: DeaiPolishResult;
    candidateId?: string;
    applied?: boolean;
    cleanActions?: string[];
  } | null>(null);
  const [deaiStreamPreview, setDeaiStreamPreview] = useState('');
  const [cleanProfile, setCleanProfile] = useState<CleanProfile>(project.lang === 'ja' ? 'web' : 'keep');
  const [selectedTargets, setSelectedTargets] = useState<number[]>([]);
  const [validatorId, setValidatorId] = useState('');
  const [reviewerId, setReviewerId] = useState('');

  const selectedChapter = project.chapters.find(c => c.id === selectedChapterId);
  const activeScope: DeaiScope = scopeKind === 'global' ? 'global' : { projectId: project.id };
  const promptWorkspace = promptConfigStore.getEffective(project.id, project.lang);
  const validatorPrompts = promptWorkspace.prompts.filter(p => p.role === 'validator');
  const reviewerPrompts = promptWorkspace.prompts.filter(p => p.role === 'reviewer');
  const effectiveValidatorId = validatorPrompts.some(p => p.id === validatorId)
    ? validatorId
    : promptWorkspace.activePromptIds.validator;
  const effectiveReviewerId = reviewerPrompts.some(p => p.id === reviewerId)
    ? reviewerId
    : promptWorkspace.activePromptIds.reviewer;

  const deaiState = useMemo(() => {
    void configTick;
    const scopeSet = scopeKind === 'global'
      ? deaiConfigStore.getGlobal()
      : deaiConfigStore.getProject(project.id);
    const effective = deaiConfigStore.getEffective(project.id, project.lang, project.world.constraints);
    const worldConstraintWords = extractWorldConstraintWords(project.world.constraints);
    const defaultWords = project.lang === 'ja' ? DEFAULT_BANNED_WORDS_JA : DEFAULT_BANNED_WORDS_ZH;
    const text = selectedChapterId ? (selectedChapter?.content || '') : customText;
    const liveInspection = inspectLightNovelProse(text, effective.bannedWords, project.lang);
    const liveAnalysis = liveInspection.analysis;
    return { scopeSet, effective, worldConstraintWords, defaultWords, liveInspection, liveAnalysis, text };
  }, [configTick, scopeKind, project.id, project.lang, project.world.constraints, selectedChapterId, selectedChapter?.content, customText]);

  const problemIndices = useMemo(
    () => [...deaiState.liveInspection.redIndices, ...deaiState.liveInspection.yellowIndices].sort((a, b) => a - b),
    [deaiState.liveInspection.redIndices, deaiState.liveInspection.yellowIndices],
  );

  useEffect(() => {
    if (deaiState.liveInspection.redIndices.length > 0) {
      setSelectedTargets(deaiState.liveInspection.redIndices);
    } else {
      setSelectedTargets(deaiState.liveInspection.yellowIndices);
    }
  }, [selectedChapterId, project.id, deaiState.liveInspection.redIndices.join(','), deaiState.liveInspection.yellowIndices.join(',')]);

  const activeSelectedTargets = useMemo(() => {
    const allowed = new Set(problemIndices);
    return selectedTargets.filter(idx => allowed.has(idx));
  }, [selectedTargets, problemIndices]);

  const loadKnownEntities = async (): Promise<KnownEntityRef[]> => {
    const refs: KnownEntityRef[] = project.characters.map(c => ({ name: c.name }));
    try {
      const rows = await db.entities.where('projectId').equals(project.id).toArray();
      for (const row of rows) {
        if (row.canonicalName) {
          refs.push({ name: row.canonicalName, aliases: row.aliases });
        }
      }
    } catch (err) {
      console.warn('读取记忆中心正典实体失败，将仅使用角色表进行保真校验：', err);
    }
    return refs;
  };

  const bumpConfig = (notice = '') => {
    setConfigTick(v => v + 1);
    if (notice) setConfigNotice(notice);
  };

  const runCleanOnly = async () => {
    const text = selectedChapterId ? (selectedChapter?.content || '') : customText;
    if (!text.trim()) {
      setConfigNotice('请先选择有正文的章节或输入待清洗文本。');
      return;
    }
    const cleanRes = cleanLightNovelProse(text, {
      lang: project.lang,
      profile: cleanProfile,
    });
    if (!cleanRes.changed) {
      setConfigNotice('当前正文排版与约物已符合该规范，无需零 Token 清洗。');
      return;
    }
    const afterInspection = inspectLightNovelProse(cleanRes.cleaned, deaiState.effective.bannedWords, project.lang);
    const knownEntities = await loadKnownEntities();
    const fidelity = verifyProseFidelity(text, cleanRes.cleaned, {
      lang: project.lang,
      mode: 'targeted',
      knownEntities,
    });
    let candidateId: string | undefined;
    if (selectedChapter) {
      await session.saveNow();
      const base = await captureWritingBase(project.id, selectedChapter);
      candidateId = await saveDraftCandidate(session, base, 'deai_polish', cleanRes.cleaned, cleanRes.cleaned);
    }
    setDeaiOutcome({
      baseText: text,
      cleanActions: cleanRes.actions,
      candidateId,
      result: {
        mode: 'targeted',
        polished: cleanRes.cleaned,
        before: deaiState.liveAnalysis,
        after: afterInspection.analysis,
        beforeInspection: deaiState.liveInspection,
        afterInspection,
        fidelity,
        touchedParagraphCount: cleanRes.actions.length,
        totalParagraphCount: deaiState.liveInspection.totalParagraphs,
        fallbackParagraphIndices: [],
        effectiveBannedWords: deaiState.effective.bannedWords,
        appliedRuleCount: 0,
      },
    });
    setConfigNotice(`已完成零 Token 清洗：${cleanRes.actions.join('；')}`);
  };

  const run = async (deaiModeOverride?: DeaiPolishMode) => {
    const intent = phase === 'deai' ? 'draft' : 'review';
    const release = activity.begin(undefined, { chapterId: selectedChapter?.id, volumeId: selectedChapter?.volumeId }, undefined, intent);
    if (!release) return;
    setLoading(true);
    setResult('');
    setDeaiOutcome(null);
    setDeaiStreamPreview('');
    try {
      const text = selectedChapterId ? (selectedChapter?.content || '') : customText;
      if (!text.trim()) {
        setResult('请先选择有正文的章节或输入需要审查的文本。');
        return;
      }
      await session.saveNow();
      if (phase === 'deai') {
        const base = selectedChapter && await captureWritingBase(project.id, selectedChapter);
        const chosenMode: DeaiPolishMode = deaiModeOverride ?? (activeSelectedTargets.length > 0 ? 'targeted' : 'full');
        const knownEntities = await loadKnownEntities();
        const outcome = await deaiPolish({
          project,
          text,
          chapter: selectedChapter,
          mode: chosenMode,
          targetParagraphIndices: chosenMode === 'targeted' ? activeSelectedTargets : undefined,
          knownEntities,
          signal: release.signal,
          onDelta: (_delta, accumulated) => setDeaiStreamPreview(accumulated),
        });
        let candidateId: string | undefined;
        if (base) candidateId = await saveDraftCandidate(session, base, 'deai_polish', outcome.polished, outcome.polished);
        setDeaiOutcome({ baseText: text, result: outcome, candidateId });
      } else if (phase === 'consistency') {
        const validatorPrompt = promptConfigStore.getRolePrompt(project.id, project.lang, 'validator', effectiveValidatorId);
        const review = await withSavedProject(session, project.id, () => taskRunner.run('continuity_review', {
          content: text,
          hardConstraints: [project.world.constraints].filter(Boolean),
          validatorPrompt,
        }, { projectId: project.id, lang: project.lang, signal: release.signal }, { targetType: 'memory', targetId: selectedChapterId || undefined }));
        const issues = (review.output as { issues: Array<{ severity: string; category: string; description: string; suggestion?: string }> }).issues;
        setResult(issues.length ? issues.map((issue, index) => `${index + 1}. **${issue.category} · ${issue.severity}**\n${issue.description}${issue.suggestion ? `\n建议：${issue.suggestion}` : ''}`).join('\n\n') : '未发现连续性问题。');
      } else {
        const reviewerPrompt = promptConfigStore.getRolePrompt(project.id, project.lang, 'reviewer', effectiveReviewerId);
        const base = await capturePlanningBase(session, project);
        const review = await evaluateReaderExperience(project, text, reviewerPrompt);
        setResult(review);
        await withSavedProject(session, project.id, () => createAnalysisCandidate(session, project.id, 'reader_review', { review }, selectedChapterId || undefined, base));
      }
    } catch (e: any) {
      if (!release.signal.aborted) setResult('错误：' + e.message);
    } finally {
      setLoading(false);
      release();
    }
  };

  const applyChapterDeaiCandidate = async () => {
    if (!deaiOutcome?.candidateId) return;
    try {
      await session.runExclusive(async () => {
        await session.saveNow();
        await candidateService.accept(deaiOutcome.candidateId!);
        await session.reload();
      });
      setDeaiOutcome({ ...deaiOutcome, applied: true });
    } catch (error) {
      session.onError(error);
    }
  };

  const exportDeaiRules = () => {
    const json = deaiConfigStore.exportConfigJson(scopeKind === 'project' ? project.id : undefined);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${scopeKind === 'global' ? 'global' : project.title}_deai_rules.json`;
    link.click();
    URL.revokeObjectURL(url);
    setConfigNotice('已导出规则 JSON');
  };

  const handleImportDeaiRules = () => {
    try {
      deaiConfigStore.importConfigJson(importJson, activeScope);
      setImportJson('');
      setShowImport(false);
      bumpConfig('已导入并生效去 AI 味规则');
    } catch (error) {
      setConfigNotice(`导入失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const phases = [
    {
      key: 'consistency' as Phase,
      label: label('整合性审查', '整合性チェック'),
      icon: ShieldCheck,
      desc: '检查角色口调一致性、时代禁用词汇、感官描写充分度、逻辑矛盾',
      color: 'text-sky-700',
      bg: 'bg-sky-50',
      border: 'border-sky-300',
      active: 'bg-sky-600 hover:bg-sky-700'
    },
    {
      key: 'reader' as Phase,
      label: label('读者体验评估', '読者目線の評価'),
      icon: Eye,
      desc: '从读者视角评估主题表现、情感曲线、代入感，并给出修改建议',
      color: 'text-rose-600',
      bg: 'bg-rose-50',
      border: 'border-rose-300',
      active: 'bg-rose-600 hover:bg-rose-700'
    },
    {
      key: 'deai' as Phase,
      label: label('去 AI 味与规则库', 'AI調の推敲とルール'),
      icon: Sparkles,
      desc: '管理禁用词与自定义去 AI 味规则，执行前后对比精修并应用到章节',
      color: 'text-amber-700',
      bg: 'bg-amber-50',
      border: 'border-amber-300',
      active: 'bg-amber-600 hover:bg-amber-700'
    },
  ];

  const currentPhase = phases.find(p => p.key === phase)!;
  const deaiDiffRows = deaiOutcome ? computeParagraphDiff(deaiOutcome.baseText, deaiOutcome.result.polished) : [];

  return (
    <div className="flex h-full">
      {/* 左侧设置 */}
      <div className="w-72 flex-shrink-0 border-r border-stone-200 bg-stone-50 flex flex-col p-5 overflow-y-auto scrollbar-thin">
        <h2 className="text-sm font-medium text-stone-700 mb-4 flex items-center gap-2">
          <FileSearch size={16} className="text-stone-400" />
          推敲与审查
        </h2>

        {/* Phase 选择 */}
        <div className="space-y-2 mb-5">
          {phases.map(p => {
            const Icon = p.icon;
            return (
              <button
                key={p.key}
                onClick={() => setPhase(p.key)}
                className={`w-full text-left p-3 rounded-xl border transition-all ${
                  phase === p.key ? `${p.border} ${p.bg}` : 'border-stone-200 bg-white hover:border-stone-300'
                }`}
              >
                <div className={`flex items-center gap-2 text-sm font-medium ${phase === p.key ? p.color : 'text-stone-600'}`}>
                  <Icon size={14} />
                  {p.label}
                </div>
                <p className="text-xs text-stone-400 mt-1 leading-relaxed">{p.desc}</p>
              </button>
            );
          })}
        </div>

        {/* 章节选择 */}
        <div className="mb-4">
          <label className="block text-xs font-medium text-stone-500 mb-1">审查章节</label>
          <div className="relative">
            <select
              value={selectedChapterId}
              onChange={e => setSelectedChapterId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-stone-200 text-sm text-stone-700 bg-white appearance-none focus:outline-none focus:ring-1 focus:ring-rose-300"
            >
              <option value="">自定义文本</option>
              {project.chapters.map(c => (
                <option key={c.id} value={c.id}>第{c.number}章 {c.title}</option>
              ))}
            </select>
            <ChevronDown size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400 pointer-events-none" />
          </div>
          {selectedChapterId && selectedChapter && (
            <p className="text-xs text-stone-400 mt-1">{selectedChapter.wordCount.toLocaleString()} 字</p>
          )}
        </div>

        {/* 自定义文本 */}
        {!selectedChapterId && (
          <div className="mb-4">
            <label className="block text-xs font-medium text-stone-500 mb-1">粘贴待审查文本</label>
            <textarea
              value={customText}
              onChange={e => setCustomText(e.target.value)}
              rows={6}
              placeholder="粘贴需要审查的段落……"
              className="w-full px-3 py-2 rounded-lg border border-stone-200 text-xs text-stone-700 bg-white resize-none focus:outline-none focus:ring-1 focus:ring-rose-300 placeholder-stone-400"
            />
          </div>
        )}

        {phase !== 'deai' && (
          <div className="mb-4">
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-stone-500">
                {phase === 'consistency' ? '校验提示词（校閲 / 校正）' : '审核提示词（编辑 / 读者）'}
              </label>
              {onNavigate && (
                <button type="button" onClick={() => onNavigate('prompts')} className="text-[11px] text-rose-600 hover:underline">
                  管理提示词
                </button>
              )}
            </div>
            {phase === 'consistency' ? (
              <select
                value={effectiveValidatorId}
                onChange={e => setValidatorId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-stone-200 text-xs text-stone-700 bg-white focus:outline-none focus:ring-1 focus:ring-rose-300"
              >
                {validatorPrompts.map(tpl => (
                  <option key={tpl.id} value={tpl.id}>{label(tpl.title, tpl.titleJa)}</option>
                ))}
              </select>
            ) : (
              <select
                value={effectiveReviewerId}
                onChange={e => setReviewerId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-stone-200 text-xs text-stone-700 bg-white focus:outline-none focus:ring-1 focus:ring-rose-300"
              >
                {reviewerPrompts.map(tpl => (
                  <option key={tpl.id} value={tpl.id}>{label(tpl.title, tpl.titleJa)}</option>
                ))}
              </select>
            )}
          </div>
        )}

        <ModuleModelPicker moduleKey={phase === 'deai' ? 'deai' : 'review'} className="mb-4" />

        {phase === 'deai' ? (
          <div className="space-y-2">
            <button
              onClick={() => void run(activeSelectedTargets.length > 0 ? 'targeted' : 'full')}
              disabled={loading}
              className={`w-full flex items-center justify-center gap-2 py-2.5 text-white text-sm font-medium shadow-sm cursor-pointer rounded-xl disabled:opacity-50 transition-colors ${currentPhase.active}`}
            >
              {loading ? <Loader2 size={15} className="animate-spin" /> : <currentPhase.icon size={15} />}
              {loading
                ? '去 AI 味精修中…'
                : activeSelectedTargets.length > 0
                  ? `局部精修选中段（${activeSelectedTargets.length} 段）`
                  : '执行整章去 AI 味精修'}
            </button>
            {activeSelectedTargets.length > 0 && (
              <button
                type="button"
                onClick={() => void run('full')}
                disabled={loading}
                className="w-full py-1.5 text-xs rounded-lg border border-stone-200 bg-white text-stone-600 hover:bg-stone-100 disabled:opacity-50"
              >
                改用整章深度去 AI 味
              </button>
            )}
          </div>
        ) : (
          <button
            onClick={() => void run()}
            disabled={loading}
            className={`w-full flex items-center justify-center gap-2 py-2.5 text-white text-sm font-medium shadow-sm cursor-pointer rounded-xl disabled:opacity-50 transition-colors ${currentPhase.active}`}
          >
            {loading ? <Loader2 size={15} className="animate-spin" /> : <currentPhase.icon size={15} />}
            {loading ? '审查中…' : '开始审查'}
          </button>
        )}

        {/* 推敲说明 */}
        <div className="mt-5 p-3 rounded-xl bg-stone-100 text-xs text-stone-500 leading-relaxed">
          <p className="font-medium text-stone-600 mb-1">推敲建议顺序</p>
          <p>① Phase A：写作前验证情节逻辑（在情节规划页完成）</p>
          <p className="mt-1">② Phase B：写作后整合性审查（口调/词汇/感官）</p>
          <p className="mt-1">③ Phase C：读者视角体验评估</p>
        </div>
      </div>

      {/* 右侧结果 */}
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-stone-100 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-medium text-stone-700 flex items-center gap-2">
              <currentPhase.icon size={15} className={currentPhase.color} />
              {currentPhase.label}
            </h3>
            <p className="text-xs text-stone-400 mt-0.5">{currentPhase.desc}</p>
          </div>
          {phase !== 'deai' && (
            <button
              type="button"
              onClick={() => void run()}
              disabled={loading}
              className={`flex items-center gap-1.5 px-4 py-2 text-white text-xs font-medium shadow-sm cursor-pointer rounded-lg disabled:opacity-50 transition-colors whitespace-nowrap ${currentPhase.active}`}
            >
              {loading ? <Loader2 size={14} className="animate-spin" /> : <currentPhase.icon size={14} />}
              {loading ? '审查中…' : '开始审查'}
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto scrollbar-thin p-6">
          {phase === 'deai' && (
            <div className="space-y-5 mb-6">
              {/* 日轻即时体检 + 零 Token 组版清洗 */}
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-amber-900">
                      日轻即时质量体检（零 Token）
                    </span>
                    {deaiState.text.trim() && (
                      <span className={`text-[11px] px-2 py-0.5 rounded-full font-medium border ${
                        deaiState.liveInspection.triage === 'PASS'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : deaiState.liveInspection.triage === 'LOCAL_EDIT'
                            ? 'bg-amber-100 text-amber-900 border-amber-300'
                            : 'bg-rose-50 text-rose-700 border-rose-200'
                      }`}>
                        {deaiState.liveInspection.triage === 'PASS'
                          ? 'PASS · 可直接过稿'
                          : deaiState.liveInspection.triage === 'LOCAL_EDIT'
                            ? `LOCAL_EDIT · 建议局部修 ${problemIndices.length} 段`
                            : 'FULL_REWRITE · 建议整章精修'}
                      </span>
                    )}
                  </div>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-white border border-amber-200 text-amber-800">
                    {deaiState.text.trim() ? `命中 ${deaiState.liveAnalysis.totalHits} 处 · 红段 ${deaiState.liveInspection.redIndices.length} / 黄段 ${deaiState.liveInspection.yellowIndices.length}` : '尚未选择正文'}
                  </span>
                </div>

                {deaiState.text.trim() && (
                  <div className="flex flex-wrap gap-3 text-[11px] text-amber-900/80">
                    <span>对话占比 {Math.round(deaiState.liveInspection.dialogueRatio * 100)}%</span>
                    <span>叙述均段长 {deaiState.liveInspection.avgNarrationLength} 字</span>
                    {project.lang === 'ja' && (
                      <>
                        <span>連続同語尾 {deaiState.liveInspection.jaEndingRepeatCount} 処</span>
                        <span>常体/敬体混在 {deaiState.liveInspection.jaStyleMixDetected ? 'あり' : 'なし'}</span>
                        <span>漢字連続 {deaiState.liveInspection.jaKanjiRunCount} 処</span>
                      </>
                    )}
                  </div>
                )}

                {deaiState.liveAnalysis.findings.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {deaiState.liveAnalysis.findings.map((item, idx) => (
                      <span key={idx} className="text-xs px-2 py-0.5 rounded-md bg-white border border-amber-200 text-amber-900">
                        {item.label} ×{item.count}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-amber-800/80">
                    {deaiState.text.trim() && problemIndices.length === 0
                      ? '本地日轻体检全绿（含短段分镜与高对话不误杀），可直接过稿或按需微调。'
                      : !deaiState.text.trim()
                        ? '请先在左侧选择章节或输入文本。'
                        : '下方标出存在日语语尾重复、排版或长段问题的段落，可勾选局部精修。'}
                  </p>
                )}

                {/* 零 Token 组版清洗栏 */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-amber-200/70">
                  <div className="flex items-center gap-2 text-xs text-amber-900">
                    <span className="font-medium">日轻组版护栏：</span>
                    <select
                      aria-label="选择组版缩进规范"
                      value={cleanProfile}
                      onChange={e => setCleanProfile(e.target.value as CleanProfile)}
                      className="px-2 py-1 rounded-md border border-amber-200 bg-white text-xs text-stone-700"
                    >
                      <option value="web">{label('Web 连载（无行首缩进）', 'Web連載・字下げなし')}</option>
                      <option value="bunko">{label('商业文库（行首全角缩进）', '文庫・全角一字下げ')}</option>
                      <option value="keep">{label('仅修标点与去重（保持缩进）', '字下げを維持')}</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    disabled={loading || !deaiState.text.trim()}
                    onClick={() => void runCleanOnly()}
                    className="px-3 py-1 rounded-lg bg-white border border-amber-300 text-amber-900 text-xs font-medium hover:bg-amber-100 disabled:opacity-50 inline-flex items-center gap-1"
                  >
                    <Wand2 size={12} /> 一键清洗排版（0 Token）
                  </button>
                </div>
              </div>

              {/* 标红/标黄段落清单（局部精修，绝不动绿段） */}
              {problemIndices.length > 0 && (
                <div className="rounded-xl border border-stone-200 bg-white p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="text-sm font-semibold text-stone-800">待精修问题段落（不动绿段）</span>
                      <span className="ml-2 text-xs text-stone-400">
                        已选 {activeSelectedTargets.length} / {problemIndices.length} 段（绿段 {deaiState.liveInspection.greenCount} 段将保持零改动）
                      </span>
                    </div>
                    <div className="flex gap-1.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setSelectedTargets(deaiState.liveInspection.redIndices)}
                        className="px-2 py-0.5 rounded border border-stone-200 text-stone-600 hover:bg-stone-50"
                      >
                        仅选红段
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedTargets(problemIndices)}
                        className="px-2 py-0.5 rounded border border-stone-200 text-stone-600 hover:bg-stone-50"
                      >
                        全选红黄段
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedTargets([])}
                        className="px-2 py-0.5 rounded border border-stone-200 text-stone-500 hover:bg-stone-50"
                      >
                        清空
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1.5 max-h-56 overflow-y-auto scrollbar-thin pr-1">
                    {problemIndices.map(idx => {
                      const p = deaiState.liveInspection.paragraphs[idx];
                      if (!p) return null;
                      const checked = activeSelectedTargets.includes(idx);
                      return (
                        <label
                          key={idx}
                          className={`flex items-start gap-2.5 p-2 rounded-lg border cursor-pointer text-xs ${
                            p.level === 'red'
                              ? 'border-rose-200 bg-rose-50/40'
                              : 'border-amber-200 bg-amber-50/40'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={e => {
                              setSelectedTargets(prev => (
                                e.target.checked
                                  ? [...new Set([...prev, idx])].sort((a, b) => a - b)
                                  : prev.filter(item => item !== idx)
                              ));
                            }}
                            className="mt-0.5"
                          />
                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                              <span className={`px-1.5 py-0.2 rounded font-medium ${
                                p.level === 'red' ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-800'
                              }`}>
                                #{idx + 1} · {p.level === 'red' ? '红段' : '黄段'}
                              </span>
                              {p.issues.map((issue, i) => (
                                <span key={i} className="px-1.5 py-0.2 rounded bg-white border border-stone-200 text-stone-600">
                                  {issue.label}
                                </span>
                              ))}
                            </div>
                            <p className="text-stone-600 truncate">{p.text}</p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 流式或完成后的前后对比 */}
              {loading && (
                <div className="rounded-xl border border-stone-200 bg-white p-4">
                  <div className="flex items-center gap-2 text-xs text-amber-700 font-medium mb-2">
                    <Loader2 size={14} className="animate-spin" /> 正在对照 {deaiState.effective.rules.filter(r => r.enabled).length} 条规则流式去 AI 味…
                  </div>
                  <div className="text-sm text-stone-700 whitespace-pre-wrap leading-relaxed">{deaiStreamPreview || '准备输出…'}</div>
                </div>
              )}

              {!loading && deaiOutcome && (
                <div className="rounded-xl border border-emerald-200 bg-white p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-stone-800">
                        {deaiOutcome.cleanActions
                          ? '零 Token 组版清洗前后对比'
                          : deaiOutcome.result.mode === 'targeted'
                            ? `局部精修对比（仅动 ${deaiOutcome.result.touchedParagraphCount}/${deaiOutcome.result.totalParagraphCount} 段，绿段未动）`
                            : '整章去 AI 味前后对比'}
                      </span>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                        AI 味命中：{deaiOutcome.result.before.totalHits} → {deaiOutcome.result.after.totalHits} 处
                      </span>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-stone-100 text-stone-700 border border-stone-200">
                        红段：{deaiOutcome.result.beforeInspection.redIndices.length} → {deaiOutcome.result.afterInspection.redIndices.length}
                      </span>
                    </div>
                    {deaiOutcome.candidateId && !deaiOutcome.applied && (
                      <button
                        onClick={() => void applyChapterDeaiCandidate()}
                        className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-medium hover:bg-rose-700 flex items-center gap-1"
                      >
                        <Check size={13} /> 确认应用到当前章
                      </button>
                    )}
                    {!selectedChapterId && !deaiOutcome.applied && (
                      <button
                        onClick={() => {
                          setCustomText(deaiOutcome.result.polished);
                          setDeaiOutcome({ ...deaiOutcome, applied: true });
                        }}
                        className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-medium hover:bg-rose-700 flex items-center gap-1"
                      >
                        <Check size={13} /> 替换左侧自定义文本
                      </button>
                    )}
                    {deaiOutcome.applied && (
                      <span className="text-xs text-emerald-700 font-medium">已应用并保存</span>
                    )}
                  </div>

                  {/* 原稿与正典保真守卫 */}
                  <div className={`rounded-lg border p-2.5 text-xs space-y-1.5 ${
                    deaiOutcome.result.fidelity.passed
                      ? 'border-emerald-200 bg-emerald-50/50 text-emerald-900'
                      : 'border-amber-300 bg-amber-50 text-amber-900'
                  }`}>
                    <div className="flex flex-wrap items-center gap-3 font-medium">
                      <span>正典保真守卫：{deaiOutcome.result.fidelity.passed ? '全部通过' : '发现潜在偏移提醒'}</span>
                      <span>字数留存 {Math.round(deaiOutcome.result.fidelity.lengthRatio * 100)}%</span>
                      <span>正典专名留存 {Math.round(deaiOutcome.result.fidelity.entityRecall * 100)}%（核验 {deaiOutcome.result.fidelity.checkedEntities.length} 项）</span>
                      <span>数字留存 {Math.round(deaiOutcome.result.fidelity.numberRecall * 100)}%</span>
                    </div>
                    {deaiOutcome.result.fallbackParagraphIndices.length > 0 && (
                      <p className="text-[11px] text-amber-800">
                        注：第 {deaiOutcome.result.fallbackParagraphIndices.map(i => i + 1).join('、')} 段未收到完整局部输出，已自动回退保留原文。
                      </p>
                    )}
                    {deaiOutcome.result.fidelity.warnings.length > 0 && (
                      <ul className="space-y-0.5 pl-4 list-disc text-[11px]">
                        {deaiOutcome.result.fidelity.warnings.map((w, i) => (
                          <li key={i} className="flex items-start gap-1">
                            <AlertTriangle size={11} className="mt-0.5 flex-shrink-0" />
                            <span>{w}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div className="rounded-lg border border-stone-200 bg-stone-50/40 p-3 space-y-1 text-sm leading-relaxed max-h-96 overflow-y-auto scrollbar-thin">
                    {deaiDiffRows.map((row, idx) => (
                      <div key={idx} className={
                        row.kind === 'removed'
                          ? 'bg-red-100/80 text-red-900 line-through px-2 py-0.5 rounded'
                          : row.kind === 'added'
                            ? 'bg-emerald-100/80 text-emerald-900 px-2 py-0.5 rounded'
                            : 'text-stone-700 px-1'
                      }>
                        {row.text || '\u00A0'}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 规则与禁用词管理 */}
              <div className="rounded-xl border border-stone-200 bg-white p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-3">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-stone-800">去 AI 味规则与禁用词库</span>
                    <div className="inline-flex rounded-lg border border-stone-200 p-0.5 bg-stone-50">
                      <button
                        onClick={() => setScopeKind('project')}
                        className={`px-2.5 py-1 text-xs rounded-md ${scopeKind === 'project' ? 'bg-white text-stone-800 shadow-sm font-medium' : 'text-stone-500'}`}
                      >
                        当前作品专属
                      </button>
                      <button
                        onClick={() => setScopeKind('global')}
                        className={`px-2.5 py-1 text-xs rounded-md ${scopeKind === 'global' ? 'bg-white text-stone-800 shadow-sm font-medium' : 'text-stone-500'}`}
                      >
                        全局默认
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button onClick={exportDeaiRules} className="px-2.5 py-1 text-xs rounded-lg border border-stone-200 text-stone-600 hover:bg-stone-50 flex items-center gap-1">
                      <Download size={12} /> 导出 JSON
                    </button>
                    <button onClick={() => setShowImport(!showImport)} className="px-2.5 py-1 text-xs rounded-lg border border-stone-200 text-stone-600 hover:bg-stone-50 flex items-center gap-1">
                      <Upload size={12} /> 导入 JSON
                    </button>
                    <button
                      onClick={() => {
                        if (!window.confirm(`确认清空${scopeKind === 'global' ? '全局' : '本作'}自定义规则与禁用词？`)) return;
                        deaiConfigStore.resetScope(activeScope);
                        bumpConfig('已恢复默认规则');
                      }}
                      className="px-2.5 py-1 text-xs rounded-lg border border-stone-200 text-stone-500 hover:bg-stone-50 flex items-center gap-1"
                    >
                      <RotateCcw size={12} /> 重置
                    </button>
                  </div>
                </div>

                {configNotice && (
                  <div className="text-xs px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200">
                    {configNotice}
                  </div>
                )}

                {showImport && (
                  <div className="p-3 rounded-lg bg-stone-50 border border-stone-200 space-y-2">
                    <textarea
                      value={importJson}
                      onChange={e => setImportJson(e.target.value)}
                      rows={4}
                      placeholder="粘贴导出的去 AI 味规则 JSON…"
                      className="w-full px-3 py-2 text-xs rounded-lg border border-stone-200 bg-white font-mono"
                    />
                    <div className="flex justify-end gap-2">
                      <button onClick={() => setShowImport(false)} className="px-2.5 py-1 text-xs text-stone-500">取消</button>
                      <button onClick={handleImportDeaiRules} className="px-3 py-1 text-xs rounded-lg bg-amber-600 text-white">确认导入</button>
                    </div>
                  </div>
                )}

                {/* 禁用词管理 */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-stone-700">
                      追加禁用词（{scopeKind === 'global' ? '全局生效' : '本作追加'} · 支持逗号/顿号/换行批量输入）
                    </label>
                    <span className="text-[11px] text-stone-400">
                      另含默认词 {deaiState.defaultWords.length} 个 + 世界观时代禁用词 {deaiState.worldConstraintWords.length} 个
                    </span>
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={bannedInput}
                      onChange={e => setBannedInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && bannedInput.trim()) {
                          e.preventDefault();
                          deaiConfigStore.addBannedWords(activeScope, bannedInput);
                          setBannedInput('');
                          bumpConfig('已追加禁用词');
                        }
                      }}
                      placeholder="例如：宛如画卷, 一股暖流, 眼神闪过一丝"
                      className="flex-1 px-3 py-1.5 rounded-lg border border-stone-200 text-xs bg-white"
                    />
                    <button
                      onClick={() => {
                        if (!bannedInput.trim()) return;
                        deaiConfigStore.addBannedWords(activeScope, bannedInput);
                        setBannedInput('');
                        bumpConfig('已追加禁用词');
                      }}
                      className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs flex items-center gap-1 hover:bg-amber-700"
                    >
                      <Plus size={12} /> 追加禁用词
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {deaiState.scopeSet.bannedWords.map(word => (
                      <span key={word} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 text-rose-800 border border-rose-200 text-xs">
                        {word}
                        <button
                          onClick={() => {
                            deaiConfigStore.removeBannedWord(activeScope, word);
                            bumpConfig();
                          }}
                          aria-label={`移除禁用词 ${word}`}
                          className="text-rose-400 hover:text-rose-700"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                    {deaiState.scopeSet.bannedWords.length === 0 && (
                      <span className="text-xs text-stone-400">当前作用域尚未单独追加禁用词，可随时在上方输入追加。</span>
                    )}
                  </div>
                </div>

                {/* 自定义规则新增 */}
                <div className="pt-2 border-t border-stone-100 space-y-2">
                  <label className="block text-xs font-medium text-stone-700">新增自定义去 AI 味规则</label>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                    <input
                      value={ruleTitle}
                      onChange={e => setRuleTitle(e.target.value)}
                      placeholder="规则名称（如：对话禁用“呢”）"
                      className="px-3 py-1.5 rounded-lg border border-stone-200 text-xs bg-white"
                    />
                    <input
                      value={ruleInstruction}
                      onChange={e => setRuleInstruction(e.target.value)}
                      placeholder="具体约束（如：所有角色对话句尾禁用“呢”“吧”等软化语气词）"
                      className="md:col-span-2 px-3 py-1.5 rounded-lg border border-stone-200 text-xs bg-white"
                    />
                  </div>
                  <button
                    onClick={() => {
                      if (!ruleTitle.trim() || !ruleInstruction.trim()) return;
                      deaiConfigStore.addCustomRule(activeScope, { title: ruleTitle, instruction: ruleInstruction });
                      setRuleTitle('');
                      setRuleInstruction('');
                      bumpConfig('已新增自定义规则');
                    }}
                    className="px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 text-xs hover:bg-amber-100 inline-flex items-center gap-1"
                  >
                    <Plus size={12} /> 添加规则到{scopeKind === 'global' ? '全局' : '本作'}
                  </button>
                </div>

                {/* 生效规则清单 */}
                <div className="pt-2 border-t border-stone-100 space-y-2">
                  <p className="text-xs font-medium text-stone-700">当前合并生效规则（可勾选启停）</p>
                  <div className="space-y-1.5 max-h-72 overflow-y-auto scrollbar-thin pr-1">
                    {deaiState.effective.rules.map(rule => {
                      const canDelete = !rule.builtIn && deaiState.scopeSet.customRules.some(item => item.id === rule.id);
                      return (
                        <div key={rule.id} className="flex items-start justify-between gap-2 p-2.5 rounded-lg border border-stone-100 bg-stone-50/50">
                          <label className="flex items-start gap-2 cursor-pointer flex-1">
                            <input
                              type="checkbox"
                              checked={rule.enabled}
                              onChange={e => {
                                deaiConfigStore.toggleRule(activeScope, rule.id, e.target.checked);
                                bumpConfig();
                              }}
                              className="mt-0.5"
                            />
                            <div>
                              <div className="flex items-center gap-1.5">
                                <span className="text-xs font-medium text-stone-800">{rule.title}</span>
                                <span className="text-[10px] px-1.5 py-0.2 rounded bg-white border border-stone-200 text-stone-500">
                                  {CATEGORY_LABELS[rule.category] || rule.category}
                                </span>
                                {!rule.builtIn && (
                                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-100 text-amber-800">自定义</span>
                                )}
                              </div>
                              <p className="text-[11px] text-stone-500 mt-0.5 leading-relaxed">{rule.instruction}</p>
                            </div>
                          </label>
                          {canDelete && (
                            <button
                              onClick={() => {
                                deaiConfigStore.deleteCustomRule(activeScope, rule.id);
                                bumpConfig();
                              }}
                              title="删除此自定义规则"
                              className="text-stone-400 hover:text-red-600 p-1"
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}

          {loading && phase !== 'deai' && (
            <div className="flex flex-col items-center justify-center h-full text-stone-400">
              <Loader2 size={32} className="animate-spin mb-3" />
              <p className="text-sm">AI 正在审查中，请稍候…</p>
            </div>
          )}
          {!loading && result && (
            <div className="animate-fade-in">
              <div className="prose prose-sm max-w-none">
                {result.split('\n').map((line, i) => {
                  if (line.startsWith('**') && line.endsWith('**')) {
                    return <h3 key={i} className="text-sm font-semibold text-stone-800 mt-4 mb-1">{line.replace(/\*\*/g, '')}</h3>;
                  }
                  if (line.startsWith('# ')) {
                    return <h2 key={i} className="text-base font-bold text-stone-800 mb-2">{line.slice(2)}</h2>;
                  }
                  if (line.trim() === '') return <div key={i} className="h-2" />;
                  return <p key={i} className="text-sm text-stone-700 leading-relaxed">{line}</p>;
                })}
              </div>
            </div>
          )}
          {!loading && phase !== 'deai' && !result && (
            <div className="flex flex-col items-center justify-center h-full text-stone-400">
              <ShieldCheck size={40} className="mb-3 opacity-30" />
              <p className="text-sm">选择审查类型和内容，点击「开始审查」</p>
              <p className="text-xs mt-1">AI 将根据作品设定进行专项检查</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
