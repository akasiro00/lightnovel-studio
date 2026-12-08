import React, { useMemo, useState } from 'react';
import { Project } from '../types';
import { evaluateReaderExperience } from '../generation';
import { ShieldCheck, Eye, Loader2, FileSearch, ChevronDown, Sparkles, Plus, Trash2, Download, Upload, RotateCcw, Check } from 'lucide-react';
import { useAIActivity } from './AIActivity';
import { useProjectSession } from '../store/ProjectStoreContext';
import { createAnalysisCandidate, createChapterContentCandidate } from '../services/ai-candidate-helpers';
import { candidateService } from '../services/candidate-service';
import { taskRunner } from '../services/task-runner';
import { deaiConfigStore, type DeaiScope } from '../services/deai-config-store';
import { deaiPolish, type DeaiPolishResult } from '../services/deai-service';
import {
  analyzeAiFlavor,
  DEFAULT_BANNED_WORDS_JA,
  DEFAULT_BANNED_WORDS_ZH,
  extractWorldConstraintWords,
} from '../utils/deai-rules';
import { computeParagraphDiff } from '../utils/text-diff';
import { promptConfigStore } from '../services/prompt-config-store';
import { getLocalizedPromptTitle } from '../utils/prompt-presets';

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
  const [deaiOutcome, setDeaiOutcome] = useState<{ baseText: string; result: DeaiPolishResult; candidateId?: string; applied?: boolean } | null>(null);
  const [deaiStreamPreview, setDeaiStreamPreview] = useState('');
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
    const liveAnalysis = analyzeAiFlavor(text, effective.bannedWords, project.lang);
    return { scopeSet, effective, worldConstraintWords, defaultWords, liveAnalysis, text };
  }, [configTick, scopeKind, project.id, project.lang, project.world.constraints, selectedChapterId, selectedChapter?.content, customText]);

  const bumpConfig = (notice = '') => {
    setConfigTick(v => v + 1);
    if (notice) setConfigNotice(notice);
  };

  const run = async () => {
    const release = activity.begin();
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
        const outcome = await deaiPolish({
          project,
          text,
          chapter: selectedChapter,
          signal: release.signal,
          onDelta: (_delta, accumulated) => setDeaiStreamPreview(accumulated),
        });
        let candidateId: string | undefined;
        if (selectedChapter) {
          candidateId = await createChapterContentCandidate(
            session,
            project.id,
            selectedChapter.id,
            'deai_polish',
            outcome.polished,
            outcome.polished,
          );
        }
        setDeaiOutcome({ baseText: text, result: outcome, candidateId });
      } else if (phase === 'consistency') {
        const validatorPrompt = promptConfigStore.getRolePrompt(project.id, project.lang, 'validator', effectiveValidatorId);
        const review = await taskRunner.run('continuity_review', {
          content: text,
          hardConstraints: [project.world.constraints].filter(Boolean),
          validatorPrompt,
        }, { projectId: project.id, lang: project.lang, signal: release.signal }, { targetType: 'memory', targetId: selectedChapterId || undefined });
        const issues = (review.output as { issues: Array<{ severity: string; category: string; description: string; suggestion?: string }> }).issues;
        setResult(issues.length ? issues.map((issue, index) => `${index + 1}. **${issue.category} · ${issue.severity}**\n${issue.description}${issue.suggestion ? `\n建议：${issue.suggestion}` : ''}`).join('\n\n') : '未发现连续性问题。');
      } else {
        const reviewerPrompt = promptConfigStore.getRolePrompt(project.id, project.lang, 'reviewer', effectiveReviewerId);
        const review = await evaluateReaderExperience(project, text, reviewerPrompt);
        setResult(review);
        await createAnalysisCandidate(session, project.id, 'reader_review', { review }, selectedChapterId || undefined);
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
      label: 'Phase B · 整合性审查',
      icon: ShieldCheck,
      desc: '检查角色口调一致性、时代禁用词汇、感官描写充分度、逻辑矛盾',
      color: 'text-mist-600',
      bg: 'bg-mist-50',
      border: 'border-mist-300',
      active: 'bg-mist-500'
    },
    {
      key: 'reader' as Phase,
      label: 'Phase C · 读者体验评估',
      icon: Eye,
      desc: '从读者视角评估主题表现、情感曲线、代入感，并给出修改建议',
      color: 'text-sakura-600',
      bg: 'bg-sakura-50',
      border: 'border-sakura-300',
      active: 'bg-sakura-500'
    },
    {
      key: 'deai' as Phase,
      label: '去 AI 味与规则库',
      icon: Sparkles,
      desc: '管理禁用词与自定义去 AI 味规则，执行前后对比精修并应用到章节',
      color: 'text-amber-700',
      bg: 'bg-amber-50',
      border: 'border-amber-300',
      active: 'bg-amber-600'
    },
  ];

  const currentPhase = phases.find(p => p.key === phase)!;
  const deaiDiffRows = deaiOutcome ? computeParagraphDiff(deaiOutcome.baseText, deaiOutcome.result.polished) : [];

  return (
    <div className="flex h-full">
      {/* 左侧设置 */}
      <div className="w-72 flex-shrink-0 border-r border-ink-200 bg-ink-50 flex flex-col p-5">
        <h2 className="text-sm font-medium text-ink-700 mb-4 flex items-center gap-2">
          <FileSearch size={16} className="text-ink-400" />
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
                  phase === p.key ? `${p.border} ${p.bg}` : 'border-ink-200 bg-white hover:border-ink-300'
                }`}
              >
                <div className={`flex items-center gap-2 text-sm font-medium ${phase === p.key ? p.color : 'text-ink-600'}`}>
                  <Icon size={14} />
                  {p.label}
                </div>
                <p className="text-xs text-ink-400 mt-1 leading-relaxed">{p.desc}</p>
              </button>
            );
          })}
        </div>

        {/* 章节选择 */}
        <div className="mb-4">
          <label className="block text-xs font-medium text-ink-500 mb-1">审查章节</label>
          <div className="relative">
            <select
              value={selectedChapterId}
              onChange={e => setSelectedChapterId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-ink-200 text-sm text-ink-700 bg-white appearance-none focus:outline-none focus:ring-1 focus:ring-sakura-300"
            >
              <option value="">自定义文本</option>
              {project.chapters.map(c => (
                <option key={c.id} value={c.id}>第{c.number}章 {c.title}</option>
              ))}
            </select>
            <ChevronDown size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-400 pointer-events-none" />
          </div>
          {selectedChapterId && selectedChapter && (
            <p className="text-xs text-ink-400 mt-1">{selectedChapter.wordCount.toLocaleString()} 字</p>
          )}
        </div>

        {/* 自定义文本 */}
        {!selectedChapterId && (
          <div className="mb-4">
            <label className="block text-xs font-medium text-ink-500 mb-1">粘贴待审查文本</label>
            <textarea
              value={customText}
              onChange={e => setCustomText(e.target.value)}
              rows={6}
              placeholder="粘贴需要审查的段落……"
              className="w-full px-3 py-2 rounded-lg border border-ink-200 text-xs text-ink-700 bg-white resize-none focus:outline-none focus:ring-1 focus:ring-sakura-300 placeholder-ink-300"
            />
          </div>
        )}

        {phase !== 'deai' && (
          <div className="mb-4">
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-ink-500">
                {phase === 'consistency' ? '校验提示词（校閲 / 校正）' : '审核提示词（编辑 / 读者）'}
              </label>
              {onNavigate && (
                <button type="button" onClick={() => onNavigate('prompts')} className="text-[11px] text-sakura-600 hover:underline">
                  管理提示词
                </button>
              )}
            </div>
            {phase === 'consistency' ? (
              <select
                value={effectiveValidatorId}
                onChange={e => setValidatorId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-ink-200 text-xs text-ink-700 bg-white focus:outline-none focus:ring-1 focus:ring-sakura-300"
              >
                {validatorPrompts.map(tpl => (
                  <option key={tpl.id} value={tpl.id}>{getLocalizedPromptTitle(tpl, project.lang)}</option>
                ))}
              </select>
            ) : (
              <select
                value={effectiveReviewerId}
                onChange={e => setReviewerId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-ink-200 text-xs text-ink-700 bg-white focus:outline-none focus:ring-1 focus:ring-sakura-300"
              >
                {reviewerPrompts.map(tpl => (
                  <option key={tpl.id} value={tpl.id}>{getLocalizedPromptTitle(tpl, project.lang)}</option>
                ))}
              </select>
            )}
          </div>
        )}

        <button
          onClick={run}
          disabled={loading}
          className={`w-full flex items-center justify-center gap-2 py-2.5 text-white text-sm rounded-xl disabled:opacity-50 transition-colors ${currentPhase.active}`}
        >
          {loading ? <Loader2 size={15} className="animate-spin" /> : <currentPhase.icon size={15} />}
          {loading ? (phase === 'deai' ? '去 AI 味精修中…' : '审查中…') : (phase === 'deai' ? '执行去 AI 味精修' : '开始审查')}
        </button>

        {/* 推敲说明 */}
        <div className="mt-5 p-3 rounded-xl bg-ink-100 text-xs text-ink-500 leading-relaxed">
          <p className="font-medium text-ink-600 mb-1">推敲建议顺序</p>
          <p>① Phase A：写作前验证情节逻辑（在情节规划页完成）</p>
          <p className="mt-1">② Phase B：写作后整合性审查（口调/词汇/感官）</p>
          <p className="mt-1">③ Phase C：读者视角体验评估</p>
        </div>
      </div>

      {/* 右侧结果 */}
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-ink-100">
          <h3 className="text-sm font-medium text-ink-700 flex items-center gap-2">
            <currentPhase.icon size={15} className={currentPhase.color} />
            {currentPhase.label}
          </h3>
          <p className="text-xs text-ink-400 mt-0.5">{currentPhase.desc}</p>
        </div>

        <div className="flex-1 overflow-y-auto scrollbar-thin p-6">
          {phase === 'deai' && (
            <div className="space-y-5 mb-6">
              {/* 本地即时体检结果 */}
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-sm font-medium text-amber-900">
                    本地即时 AI 味体检（免 Token）
                  </span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-white border border-amber-200 text-amber-800">
                    {deaiState.text.trim() ? `命中 ${deaiState.liveAnalysis.totalHits} 处 · 生效规则 ${deaiState.effective.rules.filter(r => r.enabled).length} 条 · 禁用词 ${deaiState.effective.bannedWords.length} 个` : '尚未选择正文'}
                  </span>
                </div>
                {deaiState.liveAnalysis.findings.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {deaiState.liveAnalysis.findings.map((item, idx) => (
                      <span key={idx} className="text-xs px-2 py-0.5 rounded-md bg-white border border-amber-200 text-amber-900">
                        {item.label} ×{item.count}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-amber-800/80">
                    {deaiState.text.trim() ? '本地规则暂未检出明显禁用词或机械句式，仍可执行去 AI 味提升文学质感。' : '请先在左侧选择章节或输入文本。'}
                  </p>
                )}
              </div>

              {/* 流式或完成后的前后对比 */}
              {loading && (
                <div className="rounded-xl border border-ink-200 bg-white p-4">
                  <div className="flex items-center gap-2 text-xs text-amber-700 font-medium mb-2">
                    <Loader2 size={14} className="animate-spin" /> 正在对照 {deaiState.effective.rules.filter(r => r.enabled).length} 条规则流式去 AI 味…
                  </div>
                  <div className="text-sm text-ink-700 whitespace-pre-wrap leading-relaxed">{deaiStreamPreview || '准备输出…'}</div>
                </div>
              )}

              {!loading && deaiOutcome && (
                <div className="rounded-xl border border-emerald-200 bg-white p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-ink-800">去 AI 味前后对比</span>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                        AI 味命中：{deaiOutcome.result.before.totalHits} 处 → {deaiOutcome.result.after.totalHits} 处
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
                    {deaiOutcome.applied && (
                      <span className="text-xs text-emerald-700 font-medium">已写入当前章并保存历史快照</span>
                    )}
                  </div>
                  <div className="rounded-lg border border-ink-200 bg-ink-50/40 p-3 space-y-1 text-sm leading-relaxed max-h-96 overflow-y-auto scrollbar-thin">
                    {deaiDiffRows.map((row, idx) => (
                      <div key={idx} className={
                        row.kind === 'removed'
                          ? 'bg-red-100/80 text-red-900 line-through px-2 py-0.5 rounded'
                          : row.kind === 'added'
                            ? 'bg-emerald-100/80 text-emerald-900 px-2 py-0.5 rounded'
                            : 'text-ink-700 px-1'
                      }>
                        {row.text || '\u00A0'}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 规则与禁用词管理 */}
              <div className="rounded-xl border border-ink-200 bg-white p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 pb-3">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-ink-800">去 AI 味规则与禁用词库</span>
                    <div className="inline-flex rounded-lg border border-ink-200 p-0.5 bg-ink-50">
                      <button
                        onClick={() => setScopeKind('project')}
                        className={`px-2.5 py-1 text-xs rounded-md ${scopeKind === 'project' ? 'bg-white text-ink-800 shadow-sm font-medium' : 'text-ink-500'}`}
                      >
                        当前作品专属
                      </button>
                      <button
                        onClick={() => setScopeKind('global')}
                        className={`px-2.5 py-1 text-xs rounded-md ${scopeKind === 'global' ? 'bg-white text-ink-800 shadow-sm font-medium' : 'text-ink-500'}`}
                      >
                        全局默认
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button onClick={exportDeaiRules} className="px-2.5 py-1 text-xs rounded-lg border border-ink-200 text-ink-600 hover:bg-ink-50 flex items-center gap-1">
                      <Download size={12} /> 导出 JSON
                    </button>
                    <button onClick={() => setShowImport(!showImport)} className="px-2.5 py-1 text-xs rounded-lg border border-ink-200 text-ink-600 hover:bg-ink-50 flex items-center gap-1">
                      <Upload size={12} /> 导入 JSON
                    </button>
                    <button
                      onClick={() => {
                        if (!window.confirm(`确认清空${scopeKind === 'global' ? '全局' : '本作'}自定义规则与禁用词？`)) return;
                        deaiConfigStore.resetScope(activeScope);
                        bumpConfig('已恢复默认规则');
                      }}
                      className="px-2.5 py-1 text-xs rounded-lg border border-ink-200 text-ink-500 hover:bg-ink-50 flex items-center gap-1"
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
                  <div className="p-3 rounded-lg bg-ink-50 border border-ink-200 space-y-2">
                    <textarea
                      value={importJson}
                      onChange={e => setImportJson(e.target.value)}
                      rows={4}
                      placeholder="粘贴导出的去 AI 味规则 JSON…"
                      className="w-full px-3 py-2 text-xs rounded-lg border border-ink-200 bg-white font-mono"
                    />
                    <div className="flex justify-end gap-2">
                      <button onClick={() => setShowImport(false)} className="px-2.5 py-1 text-xs text-ink-500">取消</button>
                      <button onClick={handleImportDeaiRules} className="px-3 py-1 text-xs rounded-lg bg-amber-600 text-white">确认导入</button>
                    </div>
                  </div>
                )}

                {/* 禁用词管理 */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-ink-700">
                      追加禁用词（{scopeKind === 'global' ? '全局生效' : '本作追加'} · 支持逗号/顿号/换行批量输入）
                    </label>
                    <span className="text-[11px] text-ink-400">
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
                      className="flex-1 px-3 py-1.5 rounded-lg border border-ink-200 text-xs bg-white"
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
                      <span className="text-xs text-ink-400">当前作用域尚未单独追加禁用词，可随时在上方输入追加。</span>
                    )}
                  </div>
                </div>

                {/* 自定义规则新增 */}
                <div className="pt-2 border-t border-ink-100 space-y-2">
                  <label className="block text-xs font-medium text-ink-700">新增自定义去 AI 味规则</label>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                    <input
                      value={ruleTitle}
                      onChange={e => setRuleTitle(e.target.value)}
                      placeholder="规则名称（如：对话禁用“呢”）"
                      className="px-3 py-1.5 rounded-lg border border-ink-200 text-xs bg-white"
                    />
                    <input
                      value={ruleInstruction}
                      onChange={e => setRuleInstruction(e.target.value)}
                      placeholder="具体约束（如：所有角色对话句尾禁用“呢”“吧”等软化语气词）"
                      className="md:col-span-2 px-3 py-1.5 rounded-lg border border-ink-200 text-xs bg-white"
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
                <div className="pt-2 border-t border-ink-100 space-y-2">
                  <p className="text-xs font-medium text-ink-700">当前合并生效规则（可勾选启停）</p>
                  <div className="space-y-1.5 max-h-72 overflow-y-auto scrollbar-thin pr-1">
                    {deaiState.effective.rules.map(rule => {
                      const canDelete = !rule.builtIn && deaiState.scopeSet.customRules.some(item => item.id === rule.id);
                      return (
                        <div key={rule.id} className="flex items-start justify-between gap-2 p-2.5 rounded-lg border border-ink-100 bg-ink-50/50">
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
                                <span className="text-xs font-medium text-ink-800">{rule.title}</span>
                                <span className="text-[10px] px-1.5 py-0.2 rounded bg-white border border-ink-200 text-ink-500">
                                  {CATEGORY_LABELS[rule.category] || rule.category}
                                </span>
                                {!rule.builtIn && (
                                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-100 text-amber-800">自定义</span>
                                )}
                              </div>
                              <p className="text-[11px] text-ink-500 mt-0.5 leading-relaxed">{rule.instruction}</p>
                            </div>
                          </label>
                          {canDelete && (
                            <button
                              onClick={() => {
                                deaiConfigStore.deleteCustomRule(activeScope, rule.id);
                                bumpConfig();
                              }}
                              title="删除此自定义规则"
                              className="text-ink-400 hover:text-red-600 p-1"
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
            <div className="flex flex-col items-center justify-center h-full text-ink-400">
              <Loader2 size={32} className="animate-spin mb-3" />
              <p className="text-sm">AI 正在审查中，请稍候…</p>
            </div>
          )}
          {!loading && result && (
            <div className="animate-fade-in">
              <div className="prose prose-sm max-w-none">
                {result.split('\n').map((line, i) => {
                  if (line.startsWith('**') && line.endsWith('**')) {
                    return <h3 key={i} className="text-sm font-semibold text-ink-800 mt-4 mb-1">{line.replace(/\*\*/g, '')}</h3>;
                  }
                  if (line.startsWith('# ')) {
                    return <h2 key={i} className="text-base font-bold text-ink-800 mb-2">{line.slice(2)}</h2>;
                  }
                  if (line.trim() === '') return <div key={i} className="h-2" />;
                  return <p key={i} className="text-sm text-ink-700 leading-relaxed">{line}</p>;
                })}
              </div>
            </div>
          )}
          {!loading && phase !== 'deai' && !result && (
            <div className="flex flex-col items-center justify-center h-full text-ink-300">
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
