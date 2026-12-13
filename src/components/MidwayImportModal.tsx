import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Database,
  FileText,
  Layers,
  Loader2,
  Merge,
  PenLine,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { Lang, Project, View } from '../types';
import { loadLLMConfig } from '../llm';
import ModuleModelPicker from './ModuleModelPicker';
import { BUILT_IN_GENRE_PRESETS } from '../utils/genre-presets';
import {
  deleteParsedChapter,
  mergeParsedChapterWithPrevious,
  parseManuscriptFiles,
  parseManuscriptText,
  renameParsedChapter,
  renameParsedVolume,
  splitParsedChapter,
  type ParsedManuscript,
} from '../utils/manuscript-parser';
import {
  appendManuscriptToProject,
  importManuscriptAsNewProject,
} from '../services/manuscript-import-service';
import {
  ReverseAnalysisError,
  analyzeProjectManuscript,
  extractMemoryProposalsForChapters,
  type BatchMemoryExtractResult,
  type ReverseAnalysisMergeMode,
  type ReverseAnalysisProgress,
  type ReverseAnalysisResult,
} from '../services/manuscript-analysis-service';
import { useAIActivity } from './AIActivity';
import { useProjectSession, withSavedProject } from '../store/ProjectStoreContext';
import CandidateBanner from './CandidateBanner';

export interface MidwayImportModalProps {
  mode: 'new_project' | 'existing_project';
  project?: Project;
  initialTab?: 'import' | 'analyze_existing';
  initialStep?: 'source' | 'preview' | 'analyze';
  autoStartAnalysis?: boolean;
  initialMergeMode?: ReverseAnalysisMergeMode;
  onClose: () => void;
  onProjectCreated?: (
    projectId: string,
    options: { autoAnalyze: boolean; mergeMode: ReverseAnalysisMergeMode },
  ) => Promise<void>;
  onOpenWriting?: (chapterId?: string) => void;
  onNavigate?: (view: View) => void;
}

type WizardStep = 'source' | 'preview' | 'analyze';

export default function MidwayImportModal({
  mode,
  project,
  initialTab = 'import',
  initialStep = 'source',
  autoStartAnalysis = false,
  initialMergeMode = 'merge_missing',
  onClose,
  onProjectCreated,
  onOpenWriting,
  onNavigate,
}: PropsWithDefaults) {
  const activity = useAIActivity();
  const session = useProjectSession();

  const writtenChapters = useMemo(
    () => (project?.chapters ?? []).filter(c => c.content.trim().length > 0).sort((a, b) => a.number - b.number),
    [project?.chapters],
  );
  const hasWrittenChapters = mode === 'existing_project' && writtenChapters.length > 0;
  const effectiveInitialTab = initialTab === 'analyze_existing' && hasWrittenChapters ? 'analyze_existing' : 'import';

  const [sourceTab, setSourceTab] = useState<'import' | 'analyze_existing'>(effectiveInitialTab);
  const [step, setStep] = useState<WizardStep>(initialStep);

  // Step 1: 导入源状态
  const [rawText, setRawText] = useState('');
  const [uploadedFiles, setUploadedFiles] = useState<Array<{ name: string; content: string; size: number }>>([]);
  const [splitUntitledByLength, setSplitUntitledByLength] = useState(false);
  const [dragging, setDragging] = useState(false);

  // Step 2: 预览与配置状态
  const [parsed, setParsed] = useState<ParsedManuscript | null>(null);
  const [title, setTitle] = useState(project?.title ?? '');
  const [genre, setGenre] = useState(project?.genre ?? '轻小说');
  const [lang, setLang] = useState<Lang>(project?.lang ?? 'zh');
  const [appendMode, setAppendMode] = useState<'append_last_volume' | 'new_volumes'>('append_last_volume');
  const [markLastChapterAsDraft, setMarkLastChapterAsDraft] = useState(true);
  const [analyzeAfterImport, setAnalyzeAfterImport] = useState(() => Boolean(loadLLMConfig()));
  const [splitTarget, setSplitTarget] = useState<{ volumeId: string; chapterId: string; offset: number; nextTitle: string } | null>(null);

  // Step 3: 反向分析状态
  const [mergeMode, setMergeMode] = useState<ReverseAnalysisMergeMode>(initialMergeMode);
  const [reanalyzeSummarized, setReanalyzeSummarized] = useState(false);
  const [importing, setImporting] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [progress, setProgress] = useState<ReverseAnalysisProgress | null>(null);
  const [analysisResult, setAnalysisResult] = useState<ReverseAnalysisResult | null>(null);
  const [partialCandidateId, setPartialCandidateId] = useState<string | undefined>(undefined);
  const [candidateAccepted, setCandidateAccepted] = useState(false);
  const [error, setError] = useState('');

  // 可选记忆提取状态
  const [extractingMemory, setExtractingMemory] = useState(false);
  const [memoryProgress, setMemoryProgress] = useState('');
  const [memoryResult, setMemoryResult] = useState<BatchMemoryExtractResult | null>(null);

  const autoStartedRef = useRef(false);
  const hasLLM = Boolean(loadLLMConfig());
  const busy = importing || analyzing || extractingMemory;

  useEffect(() => {
    if (autoStartAnalysis && step === 'analyze' && project && !autoStartedRef.current) {
      autoStartedRef.current = true;
      void runAnalysis(project, initialMergeMode, false);
    }
  }, [autoStartAnalysis, initialMergeMode, project, step]);

  const readFileList = async (files: FileList | File[]) => {
    setError('');
    const list = Array.from(files);
    const valid = list.filter(file => /\.(txt|md|markdown)$/i.test(file.name) || file.type.startsWith('text/'));
    if (!valid.length) {
      setError('请选择 .txt 或 .md 格式的小说文本文件。');
      return;
    }
    try {
      const loaded = await Promise.all(
        valid.map(async file => ({
          name: file.name,
          content: await file.text(),
          size: file.size,
        })),
      );
      setUploadedFiles(loaded);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '读取文件失败，请重试。');
    }
  };

  const handleParsePreview = () => {
    setError('');
    try {
      const next = uploadedFiles.length > 0
        ? parseManuscriptFiles(uploadedFiles, {
            fallbackTitle: title.trim() || undefined,
            splitUntitledByLength,
          })
        : parseManuscriptText(rawText, {
            fallbackTitle: title.trim() || undefined,
            splitUntitledByLength,
          });
      setParsed(next);
      if (mode === 'new_project') {
        if (!title.trim()) setTitle(next.suggestedTitle);
        setLang(next.detectedLang);
      }
      if (next.volumes.length > 1) {
        setAppendMode('new_volumes');
      } else {
        setAppendMode('append_last_volume');
      }
      setSplitTarget(null);
      setStep('preview');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '稿件解析失败，请检查输入内容。');
    }
  };

  const runAnalysis = async (
    targetProject: Project,
    selectedMergeMode: ReverseAnalysisMergeMode,
    forceReanalyze: boolean,
  ) => {
    if (!loadLLMConfig()) {
      setError('尚未配置 AI 接口，无法运行反向分析。请先点击右上角或侧边栏「AI 接口」完成配置。');
      return;
    }
    const release = activity.begin('已有稿件反向分析', undefined, undefined, 'plan');
    if (!release) {
      setError('当前已有其他 AI 任务正在执行，请等待完成或停止后再试。');
      return;
    }
    setError('');
    setAnalyzing(true);
    setAnalysisResult(null);
    setPartialCandidateId(undefined);
    setCandidateAccepted(false);
    setMemoryResult(null);
    setProgress({
      phase: 'batch_extract',
      completedBatches: 0,
      totalBatches: 1,
      completedChapters: 0,
      totalChapters: targetProject.chapters.filter(c => c.content.trim()).length,
      message: '正在准备分批分析已写正文…',
    });

    try {
      const result = await withSavedProject(session, targetProject.id, () => analyzeProjectManuscript(targetProject, {
        mergeMode: selectedMergeMode,
        reanalyzeSummarizedChapters: forceReanalyze,
        signal: release.signal,
        onBeforeCheckpoint: () => session.saveNow(),
        onProgress: nextProgress => {
          setProgress(nextProgress);
          activity.setStatus(nextProgress.message);
        },
        onCandidateCheckpoint: candidateId => {
          setPartialCandidateId(candidateId);
        },
      }));
      setAnalysisResult(result);
      setPartialCandidateId(result.candidateId);
    } catch (cause) {
      if (cause instanceof ReverseAnalysisError && cause.partialCandidateId) {
        setPartialCandidateId(cause.partialCandidateId);
      }
      const message = release.signal.aborted
        ? '已停止反向分析。已完成批次的章节摘要已保存为待审核候选，可直接应用或前往候选审核查看。'
        : (cause instanceof Error ? cause.message : '反向分析失败，请重试。');
      setError(message);
    } finally {
      setAnalyzing(false);
      release();
    }
  };

  const handleConfirmImport = async () => {
    if (!parsed || importing) return;
    setError('');
    setImporting(true);
    const shouldAnalyze = analyzeAfterImport && hasLLM;
    try {
      if (mode === 'new_project') {
        const imported = await importManuscriptAsNewProject(parsed, {
          title: title.trim() || parsed.suggestedTitle,
          genre: genre.trim() || '轻小说',
          lang,
          markLastChapterAsDraft,
        });
        await onProjectCreated?.(imported.projectId, {
          autoAnalyze: shouldAnalyze,
          mergeMode,
        });
        if (!shouldAnalyze) {
          onClose();
        }
        return;
      }

      if (!project) throw new Error('当前未打开作品，无法追加稿件。');
      const appended = await session.runExclusive(async () => {
        await session.saveNow();
        const latest = session.getCurrent() ?? project;
        const result = await appendManuscriptToProject(latest, parsed, {
          mode: appendMode,
          markLastChapterAsDraft,
        });
        await session.reload();
        return result;
      });

      if (shouldAnalyze) {
        setStep('analyze');
        await runAnalysis(appended.project, mergeMode, reanalyzeSummarized);
      } else {
        const lastId = appended.importedChapterIds[appended.importedChapterIds.length - 1];
        onClose();
        if (lastId) onOpenWriting?.(lastId);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导入落盘失败，请重试。');
    } finally {
      setImporting(false);
    }
  };

  const handleExtractMemory = async (recentOnly: boolean) => {
    const current = session.getCurrent() ?? project;
    if (!current || extractingMemory) return;
    const chapters = [...current.chapters]
      .filter(c => c.content.trim().length > 0)
      .sort((a, b) => a.number - b.number);
    const targetChapters = recentOnly ? chapters.slice(-5) : chapters;
    if (!targetChapters.length) return;

    const release = activity.begin('提取已写章节记忆提案', undefined, undefined, 'memory');
    if (!release) return;
    setExtractingMemory(true);
    setError('');
    setMemoryResult(null);
    try {
      await session.saveNow();
      const outcome = await extractMemoryProposalsForChapters(
        current.id,
        targetChapters.map(c => c.id),
        {
          signal: release.signal,
          onProgress: (idx, total, chTitle) => {
            const label = `正在提取记忆提案（${idx}/${total}）：${chTitle}`;
            setMemoryProgress(label);
            activity.setStatus(label);
          },
        },
      );
      setMemoryResult(outcome);
    } catch (cause) {
      if (!release.signal.aborted) {
        setError(cause instanceof Error ? cause.message : '提取记忆提案失败。');
      }
    } finally {
      setExtractingMemory(false);
      setMemoryProgress('');
      release();
    }
  };

  const lastChapterId = useMemo(() => {
    const current = session.getCurrent() ?? project;
    if (!current?.chapters.length) return undefined;
    const sorted = [...current.chapters].sort((a, b) => a.number - b.number);
    return sorted[sorted.length - 1]?.id;
  }, [project, session, candidateAccepted, analysisResult]);

  const splitCandidateChapter = useMemo(() => {
    if (!parsed || !splitTarget) return undefined;
    return parsed.volumes.find(v => v.id === splitTarget.volumeId)?.chapters.find(c => c.id === splitTarget.chapterId);
  }, [parsed, splitTarget]);

  return (
    <div
      role="dialog"
      aria-label="中途导入已有小说与反向分析"
      className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px] flex items-center justify-center p-4"
    >
      <div className="bg-white rounded-2xl border border-stone-200 shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* 页头 */}
        <div className="px-6 py-4 border-b border-stone-200 flex items-center justify-between bg-stone-50/70 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center">
              <Sparkles size={18} />
            </div>
            <div>
              <h2 className="text-base font-semibold text-stone-900">
                {mode === 'new_project' ? '导入已有小说，反向分析并续写' : '中途导入稿件 / 从正文反推设定'}
              </h2>
              <p className="text-xs text-stone-500 mt-0.5">
                {step === 'source' && '第 1 步：导入 .txt / .md 稿件或直接分析已有正文章节'}
                {step === 'preview' && '第 2 步：核对拆卷拆章结构，可合并或拆分后落盘'}
                {step === 'analyze' && '第 3 步：AI 反向梳理总纲、世界观、角色与伏笔，一键应用后继续续写'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="关闭弹窗"
            className="p-2 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100 disabled:opacity-40 cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* 主体内容 */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {error && (
            <div role="alert" className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-start gap-2.5">
              <AlertTriangle size={16} className="shrink-0 mt-0.5 text-rose-600" />
              <div className="flex-1 leading-relaxed">{error}</div>
            </div>
          )}

          {/* STEP 1: 来源选择 */}
          {step === 'source' && (
            <div className="space-y-5">
              {hasWrittenChapters && (
                <div className="inline-flex rounded-xl bg-stone-100 p-1 text-xs font-medium">
                  <button
                    type="button"
                    onClick={() => setSourceTab('import')}
                    className={`px-3.5 py-1.5 rounded-lg transition-colors cursor-pointer ${
                      sourceTab === 'import' ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-500 hover:text-stone-800'
                    }`}
                  >
                    导入 / 追加新稿件
                  </button>
                  <button
                    type="button"
                    onClick={() => setSourceTab('analyze_existing')}
                    className={`px-3.5 py-1.5 rounded-lg transition-colors cursor-pointer ${
                      sourceTab === 'analyze_existing' ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-500 hover:text-stone-800'
                    }`}
                  >
                    分析当前已写正文（{writtenChapters.length} 章）
                  </button>
                </div>
              )}

              {sourceTab === 'analyze_existing' && project ? (
                <div className="rounded-2xl border border-stone-200 bg-stone-50/70 p-5 space-y-4">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h3 className="text-sm font-semibold text-stone-900">从已有正文章节反向提取全书设定</h3>
                      <p className="text-xs text-stone-500 mt-1 leading-relaxed">
                        当前作品共有 <strong className="text-stone-800">{writtenChapters.length}</strong> 个已写正文章节，
                        合计 <strong className="text-stone-800">{writtenChapters.reduce((s, c) => s + c.wordCount, 0).toLocaleString()}</strong> 字。
                        AI 将分批读取正文，自动反推章纲、角色档案、世界观、故事总纲、分卷卷纲与伏笔。
                      </p>
                    </div>
                  </div>

                  <ModuleModelPicker moduleKey="analysis" className="bg-white border border-stone-200 rounded-xl p-4" />

                  <div className="space-y-2.5 bg-white border border-stone-200 rounded-xl p-4 text-xs">
                    <p className="font-medium text-stone-700">合并策略</p>
                    <label className="flex items-center gap-2 cursor-pointer text-stone-700">
                      <input
                        type="radio"
                        name="mergeModeExisting"
                        checked={mergeMode === 'merge_missing'}
                        onChange={() => setMergeMode('merge_missing')}
                      />
                      <span>仅补全空白模块与新增角色（保留你已经手写的总纲、世界观和章纲）</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-stone-700">
                      <input
                        type="radio"
                        name="mergeModeExisting"
                        checked={mergeMode === 'overwrite_analyzed'}
                        onChange={() => setMergeMode('overwrite_analyzed')}
                      />
                      <span>用反向分析结果刷新大纲与设定（不删除已有角色与正文）</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-stone-600 pt-1 border-t border-stone-100">
                      <input
                        type="checkbox"
                        checked={reanalyzeSummarized}
                        onChange={e => setReanalyzeSummarized(e.target.checked)}
                      />
                      <span>重新分析已填写章纲的章节（不勾选则直接复用已有章纲，节省 Token）</span>
                    </label>
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      disabled={!hasLLM || busy}
                      onClick={() => {
                        setStep('analyze');
                        void runAnalysis(project, mergeMode, reanalyzeSummarized);
                      }}
                      className="btn-primary text-sm inline-flex items-center gap-1.5"
                    >
                      <Sparkles size={14} /> 开始反向分析当前正文
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* 文件上传与拖拽区 */}
                  <div
                    onDragOver={e => { e.preventDefault(); setDragging(true); }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={e => {
                      e.preventDefault();
                      setDragging(false);
                      if (e.dataTransfer.files?.length) void readFileList(e.dataTransfer.files);
                    }}
                    className={`rounded-2xl border-2 border-dashed p-5 text-center transition-colors ${
                      dragging ? 'border-rose-400 bg-rose-50/50' : 'border-stone-200 bg-stone-50/60'
                    }`}
                  >
                    <Upload size={22} className="mx-auto text-stone-400 mb-2" />
                    <p className="text-sm text-stone-700 font-medium">拖拽或选择 .txt / .md 文件（支持一次选择多个分章文件）</p>
                    <p className="text-xs text-stone-400 mt-1">支持中文「第X卷 / 第X章」、日文「第X巻 / 第X話」、英文与 Markdown 标题自动识别</p>
                    <div className="mt-3 flex items-center justify-center gap-2">
                      <label className="btn-ghost text-xs cursor-pointer inline-flex items-center gap-1.5 bg-white">
                        <FileText size={13} /> 选择文本文件
                        <input
                          type="file"
                          accept=".txt,.md,.markdown,text/plain,text/markdown"
                          multiple
                          className="hidden"
                          onChange={e => {
                            if (e.target.files?.length) void readFileList(e.target.files);
                            e.target.value = '';
                          }}
                        />
                      </label>
                      {uploadedFiles.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setUploadedFiles([])}
                          className="btn-ghost text-xs text-stone-500"
                        >
                          清空已选文件（{uploadedFiles.length}）
                        </button>
                      )}
                    </div>
                    {uploadedFiles.length > 0 && (
                      <div className="mt-3 flex flex-wrap justify-center gap-1.5">
                        {uploadedFiles.map(file => (
                          <span key={file.name} className="text-[11px] px-2.5 py-1 rounded-full bg-white border border-stone-200 text-stone-700">
                            {file.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 粘贴文本框 */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="midway-paste-input" className="text-xs font-medium text-stone-600">
                        {uploadedFiles.length > 0 ? '已选定上传文件（清空文件后可改用下方粘贴文本）' : '或直接粘贴小说已写正文'}
                      </label>
                      {rawText.trim() && (
                        <span className="text-[11px] text-stone-400">
                          当前约 {rawText.replace(/\s/g, '').length.toLocaleString()} 字
                        </span>
                      )}
                    </div>
                    <textarea
                      id="midway-paste-input"
                      rows={8}
                      disabled={uploadedFiles.length > 0}
                      value={rawText}
                      onChange={e => setRawText(e.target.value)}
                      placeholder={'把写到一半的小说粘贴到这里，例如：\n\n第一卷 风起\n第一章 相遇\n正文内容……'}
                      className="field-input font-sans text-sm leading-relaxed disabled:bg-stone-100 disabled:text-stone-400"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <label className="flex items-center gap-2 text-xs text-stone-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={splitUntitledByLength}
                        onChange={e => setSplitUntitledByLength(e.target.checked)}
                      />
                      <span>全文无章节标题时，按约 3000 字/章自动段落切分</span>
                    </label>
                    <button
                      type="button"
                      disabled={uploadedFiles.length === 0 && !rawText.trim()}
                      onClick={handleParsePreview}
                      className="btn-primary text-sm inline-flex items-center gap-1.5"
                    >
                      解析并预览章节 <ArrowRight size={14} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* STEP 2: 拆章预览与微调 */}
          {step === 'preview' && parsed && (
            <div className="space-y-4">
              {/* 统计概览 */}
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-xl border border-stone-200 bg-stone-50 p-3">
                  <p className="text-[11px] text-stone-400">识别分卷</p>
                  <p className="text-base font-semibold text-stone-900 mt-0.5">{parsed.volumes.length} 卷</p>
                </div>
                <div className="rounded-xl border border-stone-200 bg-stone-50 p-3">
                  <p className="text-[11px] text-stone-400">识别章节</p>
                  <p className="text-base font-semibold text-stone-900 mt-0.5">{parsed.totalChapters} 章</p>
                </div>
                <div className="rounded-xl border border-stone-200 bg-stone-50 p-3">
                  <p className="text-[11px] text-stone-400">累计正文</p>
                  <p className="text-base font-semibold text-stone-900 mt-0.5">{parsed.totalWords.toLocaleString()} 字</p>
                </div>
              </div>

              {parsed.warnings.length > 0 && (
                <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 space-y-1">
                  {parsed.warnings.map((w, idx) => <p key={idx}>• {w}</p>)}
                </div>
              )}

              {/* 作品元信息或追加选项 */}
              {mode === 'new_project' ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-stone-50/70 border border-stone-200 rounded-xl p-4">
                  <label className="text-xs text-stone-600">
                    作品名称
                    <input
                      className="field-input mt-1 text-sm"
                      value={title}
                      onChange={e => setTitle(e.target.value)}
                      placeholder={parsed.suggestedTitle}
                    />
                  </label>
                  <label className="text-xs text-stone-600">
                    写作语言
                    <select
                      className="field-input mt-1 text-sm"
                      value={lang}
                      onChange={e => setLang(e.target.value as Lang)}
                    >
                      <option value="zh">中文</option>
                      <option value="ja">日本語</option>
                    </select>
                  </label>
                  <label className="text-xs text-stone-600">
                    题材（可由 AI 分析修正）
                    <select
                      className="field-input mt-1 text-sm"
                      value={genre}
                      onChange={e => setGenre(e.target.value)}
                    >
                      <option value="轻小说">轻小说（自动识别）</option>
                      {BUILT_IN_GENRE_PRESETS.map(p => (
                        <option key={p.id} value={p.value}>{p.name}</option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : (
                <div className="bg-stone-50/70 border border-stone-200 rounded-xl p-4 space-y-2 text-xs">
                  <p className="font-medium text-stone-700">追加位置</p>
                  <div className="flex flex-wrap gap-4">
                    <label className="flex items-center gap-2 cursor-pointer text-stone-700">
                      <input
                        type="radio"
                        name="appendMode"
                        checked={appendMode === 'append_last_volume'}
                        disabled={parsed.volumes.length > 1 || (project?.volumes.length ?? 0) === 0}
                        onChange={() => setAppendMode('append_last_volume')}
                      />
                      <span>追加到最后一卷末尾{parsed.volumes.length > 1 ? '（当前含多卷，请用新卷追加）' : ''}</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-stone-700">
                      <input
                        type="radio"
                        name="appendMode"
                        checked={appendMode === 'new_volumes'}
                        onChange={() => setAppendMode('new_volumes')}
                      />
                      <span>作为新分卷追加</span>
                    </label>
                  </div>
                </div>
              )}

              {/* 章节拆分工具面板 */}
              {splitTarget && splitCandidateChapter && (
                <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-rose-900">
                      拆分章节：{splitCandidateChapter.title}（{splitCandidateChapter.wordCount} 字）
                    </p>
                    <button
                      type="button"
                      onClick={() => setSplitTarget(null)}
                      className="text-xs text-stone-500 hover:text-stone-800"
                    >
                      取消拆分
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <label className="text-stone-700">
                      拆分位置（字符偏移：1 ~ {Math.max(1, splitCandidateChapter.content.length - 1)}）
                      <input
                        type="range"
                        min={1}
                        max={Math.max(1, splitCandidateChapter.content.length - 1)}
                        value={splitTarget.offset}
                        onChange={e => setSplitTarget({ ...splitTarget, offset: Number(e.target.value) })}
                        className="w-full mt-2"
                      />
                    </label>
                    <label className="text-stone-700">
                      新章节标题
                      <input
                        className="field-input mt-1 text-xs"
                        value={splitTarget.nextTitle}
                        onChange={e => setSplitTarget({ ...splitTarget, nextTitle: e.target.value })}
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="bg-white rounded-lg p-2.5 border border-stone-200">
                      <p className="text-[11px] text-stone-400 mb-1">前半部分结尾预览</p>
                      <p className="text-stone-700 whitespace-pre-wrap leading-5">
                        …{splitCandidateChapter.content.slice(Math.max(0, splitTarget.offset - 80), splitTarget.offset)}
                      </p>
                    </div>
                    <div className="bg-white rounded-lg p-2.5 border border-stone-200">
                      <p className="text-[11px] text-stone-400 mb-1">后半部分开头预览</p>
                      <p className="text-stone-700 whitespace-pre-wrap leading-5">
                        {splitCandidateChapter.content.slice(splitTarget.offset, splitTarget.offset + 80)}…
                      </p>
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        setParsed(splitParsedChapter(
                          parsed,
                          splitTarget.volumeId,
                          splitTarget.chapterId,
                          splitTarget.offset,
                          splitTarget.nextTitle,
                        ));
                        setSplitTarget(null);
                      }}
                      className="btn-primary text-xs"
                    >
                      确认拆为两章
                    </button>
                  </div>
                </div>
              )}

              {/* 分卷/章结构列表 */}
              <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
                {parsed.volumes.map((vol, vIdx) => (
                  <div key={vol.id} className="border border-stone-200 rounded-xl overflow-hidden">
                    <div className="bg-stone-50 px-4 py-2 border-b border-stone-200 flex items-center gap-2">
                      <Layers size={14} className="text-stone-400 shrink-0" />
                      <input
                        aria-label={`第${vIdx + 1}卷标题`}
                        value={vol.title}
                        onChange={e => setParsed(renameParsedVolume(parsed, vol.id, e.target.value))}
                        className="text-xs font-semibold text-stone-800 bg-transparent border-b border-transparent focus:border-rose-300 outline-none flex-1"
                      />
                      <span className="text-[11px] text-stone-400 shrink-0">{vol.chapters.length} 章</span>
                    </div>
                    <div className="divide-y divide-stone-100">
                      {vol.chapters.map((ch, cIdx) => {
                        const isVeryFirst = vIdx === 0 && cIdx === 0;
                        return (
                          <div key={ch.id} className="px-4 py-2.5 flex items-start gap-3 hover:bg-stone-50/70">
                            <BookOpen size={13} className="text-stone-400 mt-1 shrink-0" />
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2">
                                <input
                                  aria-label={`章节标题 ${ch.title}`}
                                  value={ch.title}
                                  onChange={e => setParsed(renameParsedChapter(parsed, vol.id, ch.id, e.target.value))}
                                  className="text-xs font-medium text-stone-800 bg-transparent border-b border-transparent focus:border-rose-300 outline-none flex-1 min-w-0"
                                />
                                <span className="text-[11px] text-stone-400 shrink-0">{ch.wordCount.toLocaleString()} 字</span>
                              </div>
                              <p className="text-[11px] text-stone-500 mt-1 truncate">
                                {ch.content.slice(0, 100)}
                              </p>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {!isVeryFirst && (
                                <button
                                  type="button"
                                  title="合并到上一章"
                                  onClick={() => setParsed(mergeParsedChapterWithPrevious(parsed, vol.id, ch.id))}
                                  className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100 cursor-pointer"
                                >
                                  <Merge size={13} />
                                </button>
                              )}
                              {ch.content.length >= 20 && (
                                <button
                                  type="button"
                                  title="拆分本章"
                                  onClick={() => setSplitTarget({
                                    volumeId: vol.id,
                                    chapterId: ch.id,
                                    offset: Math.floor(ch.content.length / 2),
                                    nextTitle: `${ch.title}（续）`,
                                  })}
                                  className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-stone-100 cursor-pointer"
                                >
                                  <Scissors size={13} />
                                </button>
                              )}
                              {parsed.totalChapters > 1 && (
                                <button
                                  type="button"
                                  title="删除这一章"
                                  onClick={() => setParsed(deleteParsedChapter(parsed, vol.id, ch.id))}
                                  className="p-1.5 rounded-lg text-stone-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                                >
                                  <Trash2 size={13} />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {/* 导入后设置 */}
              <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-4 space-y-2.5 text-xs">
                <label className="flex items-center gap-2 cursor-pointer text-stone-700">
                  <input
                    type="checkbox"
                    checked={markLastChapterAsDraft}
                    onChange={e => setMarkLastChapterAsDraft(e.target.checked)}
                  />
                  <span>将最后一章标记为「草稿」状态（其余导入章节标记为「完稿」，方便从最后一章继续写）</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-stone-700">
                  <input
                    type="checkbox"
                    checked={analyzeAfterImport && hasLLM}
                    disabled={!hasLLM}
                    onChange={e => setAnalyzeAfterImport(e.target.checked)}
                  />
                  <span>
                    导入后立即运行 AI 反向分析（自动补全故事总纲、世界观、角色卡片、卷纲、章纲与伏笔）
                  </span>
                </label>
                {!hasLLM && (
                  <p className="text-amber-700 pl-5">
                    当前尚未配置 AI 接口，确认后将先导入全部原文章节与版本快照；配置好接口后可在工作台一键反向分析。
                  </p>
                )}
              </div>

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setStep('source')}
                  className="btn-ghost text-sm"
                >
                  上一步：修改导入文本
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleConfirmImport()}
                  className="btn-primary text-sm inline-flex items-center gap-1.5"
                >
                  {importing && <Loader2 size={14} className="animate-spin" />}
                  {importing ? '正在落盘并创建版本快照…' : analyzeAfterImport && hasLLM ? '确认导入并开始分析' : '确认导入'}
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: 反向分析与续写引导 */}
          {step === 'analyze' && (
            <div className="space-y-5">
              {analyzing && (
                <div className="rounded-2xl border border-rose-200 bg-rose-50/50 p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2.5 text-sm font-semibold text-rose-900">
                      <Loader2 size={16} className="animate-spin text-rose-600" />
                      <span>{progress?.message || '正在分析已写正文…'}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => activity.stop()}
                      className="btn-ghost text-xs text-rose-700 border border-rose-200 bg-white"
                    >
                      停止分析
                    </button>
                  </div>
                  <div className="w-full h-2 bg-rose-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-rose-600 transition-all duration-300"
                      style={{
                        width: `${progress && progress.totalChapters > 0
                          ? Math.min(100, Math.round((progress.completedChapters / progress.totalChapters) * 75)
                            + (progress.phase === 'synthesize_story' ? 10 : progress.phase === 'synthesize_world' ? 18 : progress.phase === 'synthesize_characters' ? 23 : 0))
                          : 15}%`,
                      }}
                    />
                  </div>
                  <p className="text-xs text-stone-500">
                    已处理 {progress?.completedChapters ?? 0} / {progress?.totalChapters ?? writtenChapters.length} 章 · 每批进度会自动存为待审核候选，安全可中断。
                  </p>
                </div>
              )}

              {!analyzing && partialCandidateId && !analysisResult && (
                <CandidateBanner
                  candidateId={partialCandidateId}
                  tone="warning"
                  message="已保留此前完成批次的章节摘要候选，你可以先应用已提取部分，或关闭后重试补全："
                  onAccepted={() => setCandidateAccepted(true)}
                  onNavigateCandidates={() => {
                    onClose();
                    onNavigate?.('candidates');
                  }}
                />
              )}

              {analysisResult && (
                <div className="space-y-4">
                  <div className="rounded-2xl border border-stone-200 bg-stone-50/70 p-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="bg-white rounded-xl p-3 border border-stone-100">
                      <p className="text-stone-400">分析章节</p>
                      <p className="text-base font-semibold text-stone-900 mt-0.5">{analysisResult.analyzedChapterCount} 章</p>
                    </div>
                    <div className="bg-white rounded-xl p-3 border border-stone-100">
                      <p className="text-stone-400">归并角色</p>
                      <p className="text-base font-semibold text-stone-900 mt-0.5">{analysisResult.extractedCharacterCount} 位</p>
                    </div>
                    <div className="bg-white rounded-xl p-3 border border-stone-100">
                      <p className="text-stone-400">故事总纲</p>
                      <p className="text-base font-semibold text-stone-900 mt-0.5">
                        {analysisResult.workingProject.storyOutline.trim() ? '已生成' : '未生成'}
                      </p>
                    </div>
                    <div className="bg-white rounded-xl p-3 border border-stone-100">
                      <p className="text-stone-400">世界观设定</p>
                      <p className="text-base font-semibold text-stone-900 mt-0.5">
                        {analysisResult.workingProject.world.overview.trim() ? '已生成' : '未生成'}
                      </p>
                    </div>
                  </div>

                  {analysisResult.warnings.length > 0 && (
                    <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 space-y-1">
                      {analysisResult.warnings.map((w, i) => <p key={i}>• {w}</p>)}
                    </div>
                  )}

                  <CandidateBanner
                    key={analysisResult.candidateId}
                    candidateId={analysisResult.candidateId}
                    message="反向分析候选已生成（含总纲、世界观、角色、卷纲、章纲与伏笔），点击右侧按钮写入作品各模块："
                    onAccepted={() => setCandidateAccepted(true)}
                    onNavigateCandidates={() => {
                      onClose();
                      onNavigate?.('candidates');
                    }}
                  />

                  {/* 续写与进阶动作区 */}
                  <div className="rounded-2xl border border-stone-200 bg-white p-5 space-y-4">
                    <div className="flex items-center gap-2 text-sm font-semibold text-stone-900">
                      {candidateAccepted ? <CheckCircle2 size={16} className="text-emerald-600" /> : <PenLine size={16} className="text-rose-600" />}
                      <span>{candidateAccepted ? '设定已写入各模块，现在可以无缝继续续写！' : '应用候选后，可直接开始续写或规划后续章节'}</span>
                    </div>
                    <div className="flex flex-wrap gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenWriting?.(lastChapterId);
                        }}
                        className="btn-primary text-xs inline-flex items-center gap-1.5"
                      >
                        <PenLine size={13} /> 去写作台继续续写
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onNavigate?.('volumes');
                        }}
                        className="btn-ghost text-xs inline-flex items-center gap-1.5"
                      >
                        <Layers size={13} /> 规划后续未写分卷/章纲
                      </button>
                    </div>

                    <div className="pt-3 border-t border-stone-100 space-y-2.5">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-stone-700">
                        <Database size={13} className="text-stone-500" />
                        <span>可选：为已写正文提取记忆中心提案（带原文精确锚点，用于后续一致性检查）</span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleExtractMemory(true)}
                          className="btn-ghost text-xs"
                        >
                          {extractingMemory ? memoryProgress || '提取中…' : '提取最近 5 章记忆提案'}
                        </button>
                        {writtenChapters.length > 5 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleExtractMemory(false)}
                            className="btn-ghost text-xs"
                          >
                            提取全部 {writtenChapters.length} 章记忆提案
                          </button>
                        )}
                      </div>
                      {memoryResult && (
                        <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-900 flex flex-wrap items-center justify-between gap-2">
                          <span>
                            已完成 {memoryResult.processedChapters} 章记忆提取，生成 {memoryResult.createdCandidateIds.length} 个候选（含 {memoryResult.totalProposals} 条待审记忆提案）。
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onNavigate?.('candidates');
                            }}
                            className="underline font-medium"
                          >
                            前往候选审核 →
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {!analyzing && !analysisResult && !partialCandidateId && project && (
                <div className="text-center py-8 space-y-3">
                  <p className="text-sm text-stone-600">准备好对当前 {writtenChapters.length} 个已写章节进行反向分析。</p>
                  <button
                    type="button"
                    disabled={!hasLLM}
                    onClick={() => void runAnalysis(project, mergeMode, reanalyzeSummarized)}
                    className="btn-primary text-sm inline-flex items-center gap-1.5"
                  >
                    <Sparkles size={14} /> 重新启动反向分析
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

type PropsWithDefaults = MidwayImportModalProps;
