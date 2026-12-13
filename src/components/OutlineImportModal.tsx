import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileText,
  Layers,
  Loader2,
  ShieldAlert,
  Sparkles,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type { Project, View } from '../types';
import { loadLLMConfig } from '../llm';
import ModuleModelPicker from './ModuleModelPicker';
import CandidateBanner from './CandidateBanner';
import { useAIActivity } from './AIActivity';
import { useProjectSession } from '../store/ProjectStoreContext';
import { parseOutlineText } from '../utils/outline-parser';
import {
  applyOutlineImportToProject,
  buildOfflineOutlineData,
  createEmptyProjectAndStageOutline,
  decomposeOutlineWithAI,
  stageOutlineCandidateForExisting,
  type DiagnosisSeverity,
  type OutlineDecomposeProgress,
  type OutlineDecomposeResult,
  type OutlineMergeMode,
} from '../services/outline-import-service';

export interface OutlineImportModalProps {
  mode: 'new_project' | 'existing_project';
  project?: Project;
  onClose: () => void;
  onProjectCreated?: (projectId: string) => Promise<void>;
  onNavigate?: (view: View) => void;
}

type ModalStep = 'source' | 'review' | 'confirm';
type ReviewTab = 'structure' | 'diagnosis';

const SEVERITY_META: Record<DiagnosisSeverity, { label: string; badgeClass: string; borderClass: string }> = {
  critical: {
    label: '硬伤必改',
    badgeClass: 'border-rose-200 bg-rose-50 text-rose-700',
    borderClass: 'border-rose-200 bg-rose-50/35',
  },
  improvement: {
    label: '节奏优化',
    badgeClass: 'border-ochre-200 bg-ochre-50 text-ochre-700',
    borderClass: 'border-ochre-200 bg-ochre-50/35',
  },
  enhancement: {
    label: '爽点增强',
    badgeClass: 'border-aiiro-200 bg-aiiro-50 text-aiiro-700',
    borderClass: 'border-aiiro-200 bg-aiiro-50/35',
  },
};

const DIMENSION_LABELS: Record<string, string> = {
  completeness: '完整度',
  pacing: '节奏密度',
  logic: '逻辑可信度',
  differentiation: '差异化',
  characters: '角色塑造',
};

export default function OutlineImportModal({
  mode,
  project,
  onClose,
  onProjectCreated,
  onNavigate,
}: OutlineImportModalProps) {
  const activity = useAIActivity();
  const session = useProjectSession();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [step, setStep] = useState<ModalStep>('source');
  const [rawText, setRawText] = useState('');
  const [fileName, setFileName] = useState('');
  const [dragging, setDragging] = useState(false);
  const [includeDiagnosis, setIncludeDiagnosis] = useState(true);
  const [mergeMode, setMergeMode] = useState<OutlineMergeMode>('merge_missing');

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<OutlineDecomposeProgress | null>(null);
  const [result, setResult] = useState<OutlineDecomposeResult | null>(null);
  const [reviewTab, setReviewTab] = useState<ReviewTab>('structure');
  const [expandedVolumes, setExpandedVolumes] = useState<Record<number, boolean>>({ 1: true });
  const [selectedSuggestions, setSelectedSuggestions] = useState<Set<string>>(() => new Set());

  const [staging, setStaging] = useState(false);
  const [staged, setStaged] = useState<{ projectId: string; candidateId: string } | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState('');

  const hasLLM = Boolean(loadLLMConfig());
  const previewParse = useMemo(() => (rawText.trim() ? parseOutlineText(rawText) : null), [rawText]);

  const handleFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setError('');
    try {
      const pieces: string[] = [];
      for (const file of Array.from(files)) {
        const text = await file.text();
        if (text.trim()) pieces.push(text.trim());
      }
      if (!pieces.length) {
        setError('所选文件为空，请粘贴大纲文本或选择非空 .md / .txt 文件。');
        return;
      }
      setFileName(files.length === 1 ? files[0].name : `${files.length} 个文件`);
      setRawText(pieces.join('\n\n'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '读取大纲文件失败。');
    }
  };

  const handleOfflineExtract = () => {
    setError('');
    if (!rawText.trim()) {
      setError('请先粘贴大纲文本或上传 .md / .txt 文件。');
      return;
    }
    const parsed = parseOutlineText(rawText);
    const extracted = buildOfflineOutlineData(rawText, parsed);
    setResult({ parsed, extracted, warnings: [] });
    setSelectedSuggestions(new Set());
    setReviewTab('structure');
    setExpandedVolumes(parsed.volumes.length ? { [parsed.volumes[0].number]: true } : {});
    setStep('review');
  };

  const handleAIDecompose = async () => {
    setError('');
    if (!rawText.trim()) {
      setError('请先粘贴大纲文本或上传 .md / .txt 文件。');
      return;
    }
    if (!hasLLM) {
      setError('尚未配置 AI 接口，可点击左下角先配置，或使用「仅本地结构导入」。');
      return;
    }
    const release = activity.begin('拆解并诊断成熟大纲', undefined, undefined, 'plan');
    if (!release) {
      setError('当前已有其他 AI 任务正在执行，请先等待完成或停止后再试。');
      return;
    }
    setRunning(true);
    setProgress({ phase: 'parse', message: '正在解析大纲格式…' });
    try {
      const decomposed = await decomposeOutlineWithAI(rawText, {
        langHint: project?.lang,
        includeDiagnosis,
        signal: release.signal,
        onProgress: next => {
          setProgress(next);
          activity.setStatus(next.message);
        },
      });
      setResult(decomposed);
      const criticalIds = new Set(
        (decomposed.diagnosis?.suggestions ?? [])
          .filter(s => s.severity === 'critical')
          .map(s => s.id),
      );
      setSelectedSuggestions(criticalIds);
      setReviewTab(decomposed.diagnosis ? 'diagnosis' : 'structure');
      setExpandedVolumes(decomposed.extracted.volumes.length ? { [decomposed.extracted.volumes[0].number]: true } : {});
      setStep('review');
    } catch (cause) {
      setError(release.signal.aborted
        ? '已停止拆解。你可以修改文本后重试或选择本地结构导入。'
        : (cause instanceof Error ? cause.message : '大纲拆解失败，请重试。'));
    } finally {
      setRunning(false);
      setProgress(null);
      release();
    }
  };

  const handleStageCandidate = async () => {
    if (!result || staging) return;
    setError('');
    setStaging(true);
    try {
      const acceptedIds = [...selectedSuggestions];
      if (mode === 'existing_project' && project) {
        const latest = session.getCurrent() ?? project;
        const working = applyOutlineImportToProject(latest, result.extracted, {
          mergeMode,
          acceptedSuggestionIds: acceptedIds,
          diagnosis: result.diagnosis,
        });
        const candidateId = await stageOutlineCandidateForExisting(session, latest, working);
        setStaged({ projectId: latest.id, candidateId });
      } else {
        const created = await createEmptyProjectAndStageOutline(result.extracted, {
          acceptedSuggestionIds: acceptedIds,
          diagnosis: result.diagnosis,
        });
        await onProjectCreated?.(created.projectId);
        setStaged(created);
      }
      setAccepted(false);
      setStep('confirm');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '生成规划候选失败，请重试。');
    } finally {
      setStaging(false);
    }
  };

  const toggleSuggestion = (id: string) => {
    setSelectedSuggestions(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const suggestions = result?.diagnosis?.suggestions ?? [];
  const chaptersByVolume = useMemo(() => {
    const map = new Map<number, typeof result extends null ? never : NonNullable<typeof result>['extracted']['chapters']>();
    if (!result) return map;
    for (const ch of result.extracted.chapters) {
      const volNum = ch.volumeNumber ?? result.extracted.volumes[0]?.number ?? 1;
      const list = map.get(volNum) ?? [];
      list.push(ch);
      map.set(volNum, list);
    }
    return map;
  }, [result]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="导入已有大纲"
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink-950/45 p-4 sm:p-6"
    >
      <div className="paper-sheet flex max-h-[90dvh] w-full max-w-4xl flex-col overflow-hidden">
        {/* 顶栏 */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-paper-300 bg-paper-50 px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Layers size={18} className="shrink-0 text-rose-600" />
              <h2 className="font-serif text-base font-semibold text-stone-900">
                导入成熟大纲 · 自动拆解与编辑诊断
              </h2>
            </div>
            <p className="mt-1 text-xs text-stone-500">
              兼容 Markdown 表格、多级标题或散文企划；只拆解规划与设定，绝不写入或覆盖正文，结果先入候选区确认。
            </p>
          </div>
          <button
            type="button"
            disabled={running || staging}
            onClick={onClose}
            aria-label="关闭导入大纲窗口"
            className="rounded-lg p-1.5 text-stone-400 transition-colors hover:bg-paper-200 hover:text-stone-700 disabled:opacity-40"
          >
            <X size={18} />
          </button>
        </header>

        {/* 步骤指示条 */}
        <div className="flex shrink-0 items-center gap-2 border-b border-paper-300 bg-paper-100/80 px-5 py-2.5 text-xs">
          {([
            { id: 'source' as ModalStep, num: 1, label: '导入大纲文本' },
            { id: 'review' as ModalStep, num: 2, label: '拆解预览与编辑诊断' },
            { id: 'confirm' as ModalStep, num: 3, label: '生成候选并生效' },
          ]).map(item => {
            const active = step === item.id;
            return (
              <div
                key={item.id}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 ${
                  active ? 'bg-ink-900 font-medium text-paper-50' : 'text-stone-500'
                }`}
              >
                <span className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] tabular-nums ${
                  active ? 'bg-rose-600 text-paper-50' : 'bg-paper-300 text-stone-600'
                }`}>
                  {item.num}
                </span>
                <span>{item.label}</span>
              </div>
            );
          })}
        </div>

        {/* 主体内容 */}
        <div className="min-h-0 flex-1 overflow-y-auto bg-paper-100 p-5 sm:p-6 scrollbar-thin">
          {error && (
            <div role="alert" className="mb-4 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-rose-600" />
              <span>{error}</span>
            </div>
          )}

          {step === 'source' && (
            <div className="space-y-4">
              {/* 拖拽 / 文件上传 */}
              <div
                onDragOver={e => { e.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={e => {
                  e.preventDefault();
                  setDragging(false);
                  void handleFiles(e.dataTransfer.files);
                }}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed p-4 transition-colors ${
                  dragging ? 'border-rose-500 bg-rose-50/70' : 'border-paper-400 bg-paper-50'
                }`}
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-stone-800">
                    {fileName ? `已载入：${fileName}` : '上传大纲文件（.md / .txt），或直接在下方粘贴大纲'}
                  </p>
                  <p className="mt-0.5 text-xs text-stone-500">
                    支持全书卷纲表、逐话明细表、分幕大纲、人物/世界观设定书混排。
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".md,.markdown,.txt,text/plain,text/markdown"
                    className="hidden"
                    onChange={e => void handleFiles(e.target.files)}
                  />
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => fileInputRef.current?.click()}
                    className="btn-ghost text-xs"
                  >
                    <Upload size={13} /> 选择文件
                  </button>
                  {rawText && (
                    <button
                      type="button"
                      disabled={running}
                      onClick={() => { setRawText(''); setFileName(''); setError(''); }}
                      className="btn-ghost text-xs"
                    >
                      清空
                    </button>
                  )}
                </div>
              </div>

              {/* 大纲文本框 */}
              <div>
                <label htmlFor="outline-raw-input" className="field-label">大纲全文内容</label>
                <textarea
                  id="outline-raw-input"
                  rows={11}
                  disabled={running}
                  value={rawText}
                  onChange={e => setRawText(e.target.value)}
                  placeholder="粘贴你的系列大纲、分卷表、逐话细纲、世界观与角色企划……"
                  className="field-input resize-y font-mono text-xs leading-6"
                />
              </div>

              {/* 实时确定性预嗅探条 */}
              {previewParse && (
                <div className="rounded-xl border border-aiiro-200 bg-aiiro-50/70 px-4 py-3 text-xs text-aiiro-700">
                  <div className="flex flex-wrap items-center gap-2 font-medium">
                    <FileText size={14} className="shrink-0" />
                    <span>结构预检：</span>
                    {previewParse.formatHints.map(hint => (
                      <span key={hint} className="rounded-full border border-aiiro-200 bg-paper-50 px-2 py-0.5 text-[11px]">
                        {hint}
                      </span>
                    ))}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] tabular-nums">
                    {previewParse.suggestedTitle && <span>候选书名：《{previewParse.suggestedTitle}》</span>}
                    <span>识别模式：{previewParse.detectedMode === 'web' ? 'Web 连载' : '文库版'}</span>
                    {previewParse.detectedTotalWords && <span>目标总字数：{previewParse.detectedTotalWords.toLocaleString()} 字</span>}
                    {previewParse.detectedChapterWords && <span>单章字数：{previewParse.detectedChapterWords.toLocaleString()} 字</span>}
                    <span>已识别分卷：{previewParse.volumes.length} 卷</span>
                    <span>已识别细纲：{previewParse.chapters.length} 话/章</span>
                  </div>
                </div>
              )}

              {/* 策略与模型配置 */}
              <div className="paper-sheet space-y-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-stone-700">
                    <input
                      type="checkbox"
                      checked={includeDiagnosis}
                      disabled={running}
                      onChange={e => setIncludeDiagnosis(e.target.checked)}
                    />
                    <span className="font-medium">同步生成「编辑部诊断报告」与可勾选优化建议（推荐）</span>
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <ModuleModelPicker moduleKey="planning" compact />
                    {includeDiagnosis && <ModuleModelPicker moduleKey="review" compact />}
                  </div>
                </div>

                {mode === 'existing_project' && (
                  <div className="flex flex-wrap items-center gap-4 border-t border-paper-200 pt-3 text-xs text-stone-700">
                    <span className="font-medium text-stone-600">合入当前作品方式：</span>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="radio"
                        name="outline-merge-mode"
                        checked={mergeMode === 'merge_missing'}
                        onChange={() => setMergeMode('merge_missing')}
                      />
                      <span>仅补全空白（保护已有规划）</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="radio"
                        name="outline-merge-mode"
                        checked={mergeMode === 'overwrite_planning'}
                        onChange={() => setMergeMode('overwrite_planning')}
                      />
                      <span>覆盖规划字段（绝对保留所有已写正文）</span>
                    </label>
                  </div>
                )}
              </div>

              {running && progress && (
                <div role="status" className="flex items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
                  <Loader2 size={15} className="animate-spin shrink-0 text-rose-600" />
                  <span>{progress.message}</span>
                </div>
              )}
            </div>
          )}

          {step === 'review' && result && (
            <div className="space-y-4">
              {result.warnings.length > 0 && (
                <div className="rounded-xl border border-ochre-200 bg-ochre-50 px-4 py-3 text-xs text-ochre-700">
                  {result.warnings.map((w, idx) => (
                    <p key={idx}>{w}</p>
                  ))}
                </div>
              )}

              {/* 视图切换：拆解结果 vs 编辑部诊断 */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div role="tablist" aria-label="拆解结果切换" className="inline-flex rounded-xl border border-paper-300 bg-paper-200/80 p-1">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={reviewTab === 'structure'}
                    onClick={() => setReviewTab('structure')}
                    className={`rounded-lg px-3 py-1.5 text-xs transition-all ${
                      reviewTab === 'structure' ? 'bg-paper-50 font-medium text-stone-900 shadow-sm' : 'text-stone-500 hover:text-stone-900'
                    }`}
                  >
                    拆解结构预览（{result.extracted.volumes.length} 卷 · {result.extracted.chapters.length} 话）
                  </button>
                  {result.diagnosis && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={reviewTab === 'diagnosis'}
                      onClick={() => setReviewTab('diagnosis')}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs transition-all ${
                        reviewTab === 'diagnosis' ? 'bg-paper-50 font-medium text-stone-900 shadow-sm' : 'text-stone-500 hover:text-stone-900'
                      }`}
                    >
                      <span>编辑部诊断与建议</span>
                      <span className="rounded-full bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 tabular-nums">
                        {result.diagnosis.overallScore}分 · {suggestions.length}条
                      </span>
                    </button>
                  )}
                </div>
                <span className="text-xs text-stone-500 tabular-nums">
                  已勾选采纳 {selectedSuggestions.size} 条编辑优化建议
                </span>
              </div>

              {reviewTab === 'structure' && (
                <div className="space-y-4">
                  {/* 作品规格卡片 */}
                  <section className="paper-sheet p-4">
                    <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-paper-200 pb-2.5">
                      <h3 className="font-serif text-base font-semibold text-stone-900">
                        《{result.extracted.title || '未定书名'}》
                      </h3>
                      <div className="flex flex-wrap gap-1.5 text-[11px] tabular-nums">
                        <span className="rounded-full bg-paper-200 px-2 py-0.5 text-stone-700">
                          {result.extracted.writingMode === 'web' ? 'Web 连载' : '文库版'}
                        </span>
                        {result.extracted.genre && (
                          <span className="rounded-full bg-paper-200 px-2 py-0.5 text-stone-700">
                            {result.extracted.genre}
                          </span>
                        )}
                        {result.extracted.targetWords && (
                          <span className="rounded-full bg-celadon-50 px-2 py-0.5 text-celadon-700">
                            总目标 {result.extracted.targetWords.toLocaleString()} 字
                          </span>
                        )}
                        {result.extracted.chapterTargetLength && (
                          <span className="rounded-full bg-aiiro-50 px-2 py-0.5 text-aiiro-700">
                            单话约 {result.extracted.chapterTargetLength.toLocaleString()} 字
                          </span>
                        )}
                      </div>
                    </div>
                    {result.extracted.summary && (
                      <p className="mt-3 text-xs leading-relaxed text-stone-700">{result.extracted.summary}</p>
                    )}
                    {result.extracted.storyOutline && (
                      <details className="mt-3 text-xs">
                        <summary className="cursor-pointer font-medium text-stone-700">查看主线总纲、主题与伏笔</summary>
                        <div className="mt-2 space-y-2 rounded-lg border border-paper-200 bg-paper-100/70 p-3 leading-relaxed text-stone-700 whitespace-pre-wrap">
                          {result.extracted.theme && <p><strong>主题：</strong>{result.extracted.theme}</p>}
                          {result.extracted.emotionCurve && <p><strong>情绪曲线：</strong>{result.extracted.emotionCurve}</p>}
                          <p>{result.extracted.storyOutline}</p>
                          {result.extracted.foreshadowing && <p><strong>伏笔布局：</strong>{result.extracted.foreshadowing}</p>}
                        </div>
                      </details>
                    )}
                  </section>

                  {/* 角色卡片 */}
                  {result.extracted.characters.length > 0 && (
                    <section className="paper-sheet p-4">
                      <h4 className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-stone-800">
                        <Users size={14} className="text-aiiro-600" />
                        <span>已聚合角色（{result.extracted.characters.length} 人）</span>
                      </h4>
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        {result.extracted.characters.map((ch, idx) => (
                          <div key={`${ch.name}-${idx}`} className="rounded-xl border border-paper-200 bg-paper-100/60 p-3 text-xs">
                            <div className="flex items-center justify-between gap-2">
                              <strong className="font-serif text-sm text-stone-900">{ch.name}</strong>
                              <span className="rounded-full bg-paper-200 px-2 py-0.5 text-[10px] text-stone-600">
                                {ch.role ?? '其他'}
                              </span>
                            </div>
                            {(ch.publicFace || ch.privateFace) && (
                              <p className="mt-1.5 text-stone-600">
                                {[ch.publicFace && `表：${ch.publicFace}`, ch.privateFace && `里：${ch.privateFace}`].filter(Boolean).join(' ｜ ')}
                              </p>
                            )}
                            {ch.notes && <p className="mt-1 text-[11px] text-stone-500">{ch.notes}</p>}
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* 分卷与逐话预览 */}
                  <section className="space-y-2.5">
                    <h4 className="flex items-center gap-1.5 text-xs font-semibold text-stone-700">
                      <BookOpen size={14} className="text-rose-600" />
                      <span>分卷与逐话拆解明细</span>
                    </h4>
                    {result.extracted.volumes.map(vol => {
                      const volChaps = chaptersByVolume.get(vol.number) ?? [];
                      const expanded = Boolean(expandedVolumes[vol.number]);
                      return (
                        <div key={vol.number} className="paper-sheet overflow-hidden">
                          <button
                            type="button"
                            onClick={() => setExpandedVolumes(prev => ({ ...prev, [vol.number]: !prev[vol.number] }))}
                            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-paper-100/60"
                          >
                            <div className="min-w-0">
                              <p className="font-serif text-sm font-semibold text-stone-900">
                                第{vol.number}{result.extracted.writingMode === 'web' ? '篇' : '卷'} · {vol.title}
                              </p>
                              <p className="mt-0.5 text-[11px] text-stone-500 tabular-nums">
                                目标 {vol.targetChapterCount ?? '?'} 话 · 已拆入 {volChaps.length} 话细纲
                              </p>
                            </div>
                            {expanded ? <ChevronDown size={16} className="shrink-0 text-stone-400" /> : <ChevronRight size={16} className="shrink-0 text-stone-400" />}
                          </button>
                          {expanded && (
                            <div className="space-y-3 border-t border-paper-200 bg-paper-100/40 p-4 text-xs">
                              {vol.outline && (
                                <p className="whitespace-pre-wrap leading-relaxed text-stone-700">{vol.outline}</p>
                              )}
                              {volChaps.length > 0 && (
                                <div className="max-h-72 space-y-2 overflow-y-auto pr-1 scrollbar-thin">
                                  {volChaps.map(c => (
                                    <div key={c.number} className="rounded-lg border border-paper-200 bg-paper-50 p-3">
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="font-medium text-stone-900 tabular-nums">
                                          第{c.number}{result.extracted.writingMode === 'web' ? '话' : '章'} · {c.title}
                                        </span>
                                        {c.targetWords && (
                                          <span className="text-[11px] text-stone-400 tabular-nums">{c.targetWords} 字</span>
                                        )}
                                      </div>
                                      {c.summary && (
                                        <p className="mt-1 whitespace-pre-wrap leading-relaxed text-stone-600">{c.summary}</p>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </section>
                </div>
              )}

              {reviewTab === 'diagnosis' && result.diagnosis && (
                <div className="space-y-4">
                  {/* 综合评述卡 */}
                  <section className="paper-sheet p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <ShieldAlert size={17} className="text-rose-600" />
                          <h3 className="font-serif text-base font-semibold text-stone-900">编辑部综合诊断</h3>
                        </div>
                        <p className="mt-2 text-sm leading-relaxed text-stone-800">{result.diagnosis.verdict}</p>
                      </div>
                      <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-center shrink-0">
                        <span className="block text-[10px] text-rose-700">商业完成度</span>
                        <strong className="font-serif text-xl text-rose-700 tabular-nums">{result.diagnosis.overallScore}</strong>
                      </div>
                    </div>

                    {result.diagnosis.strengths.length > 0 && (
                      <div className="mt-4">
                        <p className="mb-1.5 text-xs font-medium text-celadon-700">核心亮点</p>
                        <ul className="space-y-1 text-xs text-stone-700 list-disc pl-4">
                          {result.diagnosis.strengths.map((item, idx) => <li key={idx}>{item}</li>)}
                        </ul>
                      </div>
                    )}

                    {result.diagnosis.missingGaps.length > 0 && (
                      <div className="mt-3 rounded-lg border border-ochre-200 bg-ochre-50/70 p-3">
                        <p className="mb-1 text-xs font-medium text-ochre-700">结构与展开缺口</p>
                        <ul className="space-y-1 text-xs text-ochre-700 list-disc pl-4">
                          {result.diagnosis.missingGaps.map((item, idx) => <li key={idx}>{item}</li>)}
                        </ul>
                      </div>
                    )}
                  </section>

                  {/* 勾选采纳建议清单 */}
                  <section className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-stone-700">
                        可选优化提案（勾选后才随大纲写入候选，未勾选保留你的原案）
                      </span>
                      <div className="flex gap-2 text-xs">
                        <button
                          type="button"
                          className="btn-ghost py-1 px-2.5 text-xs"
                          onClick={() => setSelectedSuggestions(new Set(suggestions.filter(s => s.severity === 'critical').map(s => s.id)))}
                        >
                          仅选硬伤
                        </button>
                        <button
                          type="button"
                          className="btn-ghost py-1 px-2.5 text-xs"
                          onClick={() => setSelectedSuggestions(new Set(suggestions.map(s => s.id)))}
                        >
                          全选
                        </button>
                        <button
                          type="button"
                          className="btn-ghost py-1 px-2.5 text-xs"
                          onClick={() => setSelectedSuggestions(new Set())}
                        >
                          全部保留原案
                        </button>
                      </div>
                    </div>

                    {suggestions.map(s => {
                      const checked = selectedSuggestions.has(s.id);
                      const meta = SEVERITY_META[s.severity];
                      return (
                        <label
                          key={s.id}
                          className={`block cursor-pointer rounded-xl border p-4 transition-colors ${
                            checked ? meta.borderClass : 'border-paper-300 bg-paper-50 hover:border-paper-400'
                          }`}
                        >
                          <div className="flex items-start gap-3">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleSuggestion(s.id)}
                              className="mt-1 shrink-0"
                            />
                            <div className="min-w-0 flex-1 space-y-1.5 text-xs">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}>
                                  {meta.label}
                                </span>
                                <span className="rounded-full bg-paper-200 px-2 py-0.5 text-[10px] text-stone-600">
                                  {DIMENSION_LABELS[s.dimension] ?? s.dimension} · {s.targetRef || s.targetScope}
                                </span>
                                <strong className="font-serif text-sm text-stone-900">{s.title}</strong>
                              </div>
                              <p className="text-stone-600"><strong className="text-stone-800">原案隐患：</strong>{s.issue}</p>
                              <p className="text-stone-700"><strong className="text-stone-900">优化方案：</strong>{s.proposal}</p>
                              {s.patchText && (
                                <p className="rounded-lg border border-paper-200 bg-paper-50/90 px-3 py-2 text-[11px] text-stone-600">
                                  <strong className="text-stone-700">勾选后补充内容：</strong>{s.patchText}
                                </p>
                              )}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </section>
                </div>
              )}
            </div>
          )}

          {step === 'confirm' && staged && (
            <div className="mx-auto max-w-xl space-y-4 py-6">
              <div className="paper-sheet p-5 text-center">
                <CheckCircle2 size={28} className="mx-auto text-celadon-600" />
                <h3 className="mt-2 font-serif text-lg font-semibold text-stone-900">
                  已生成大纲拆解规划候选
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-stone-600">
                  本次拆解结果（含 {result?.extracted.volumes.length ?? 0} 卷、{result?.extracted.chapters.length ?? 0} 话及 {selectedSuggestions.size} 条已勾选优化）已按架构红线存入候选队列，所有已有正文均完整保留。
                </p>
              </div>

              <CandidateBanner
                candidateId={staged.candidateId}
                tone="success"
                message={accepted ? '已接受并写入当前作品！现在可以直接前往创作引导开始写作。' : '请确认接受规划候选，或前往「候选审核」逐项核对详情。'}
                onAccepted={() => setAccepted(true)}
                onNavigateCandidates={() => {
                  onClose();
                  onNavigate?.('candidates');
                }}
              />
            </div>
          )}
        </div>

        {/* 底栏动作 */}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-paper-300 bg-paper-50 px-5 py-3.5">
          {step === 'source' && (
            <>
              <button type="button" disabled={running} onClick={onClose} className="btn-ghost text-xs">
                取消
              </button>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={running || !rawText.trim()}
                  onClick={handleOfflineExtract}
                  className="btn-ghost text-xs"
                >
                  仅本地结构导入
                </button>
                <button
                  type="button"
                  disabled={running || !rawText.trim() || !hasLLM}
                  onClick={() => void handleAIDecompose()}
                  className="btn-primary text-xs"
                >
                  {running ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                  {running ? '拆解分析中…' : 'AI 自动拆解并诊断'}
                </button>
              </div>
            </>
          )}

          {step === 'review' && (
            <>
              <button type="button" disabled={staging} onClick={() => setStep('source')} className="btn-ghost text-xs">
                返回修改原文
              </button>
              <button
                type="button"
                disabled={staging}
                onClick={() => void handleStageCandidate()}
                className="btn-primary text-xs"
              >
                {staging ? <Loader2 size={14} className="animate-spin" /> : <ArrowRight size={14} />}
                {staging ? '正在生成候选…' : '生成规划候选（候选先行）'}
              </button>
            </>
          )}

          {step === 'confirm' && (
            <>
              <button type="button" onClick={onClose} className="btn-ghost text-xs">
                完成并关闭
              </button>
              {accepted && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigate?.('workshop');
                  }}
                  className="btn-primary text-xs"
                >
                  前往创作引导 <ArrowRight size={14} />
                </button>
              )}
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
