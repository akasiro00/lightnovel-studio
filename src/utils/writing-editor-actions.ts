export type CenterEditorMode = 'hidden' | 'deai' | 'ai' | 'prose';

/**
 * 优先引导有分节或文库版作品进入「按节」完整写作，避免误触发短续写导致篇幅不足。
 */
export function resolveDefaultAiMode(
  chapter?: { scenes?: unknown[] | null } | null,
  writingMode?: 'bunko' | 'web',
): 'section' | 'continue' {
  if ((chapter?.scenes?.length ?? 0) > 0 || writingMode !== 'web') {
    return 'section';
  }
  return 'continue';
}

export interface ResolveCenterEditorBarInput {
  chapterContent: string;
  aiResult: string;
  aiLoading: boolean;
  hasAiCandidate: boolean;
  deaiBaseText: string;
  deaiResult: string;
  deaiLoading: boolean;
  hasDeaiCandidate: boolean;
  isCurrentChapterResult: boolean;
  hasSelection: boolean;
}

export interface CenterEditorBarState {
  mode: CenterEditorMode;
  showBar: boolean;
  hasProse: boolean;
  aiError: string;
  deaiError: string;
  showDeaiButton: boolean;
  showRewriteButton: boolean;
  showAcceptButton: boolean;
  showAcceptOriginalButton: boolean;
  showCopyButton: boolean;
  showDiscardButton: boolean;
}

/**
 * 统一判定写作台中间编辑区底部操作栏与内嵌 AI / 去味预览状态。
 */
export function resolveCenterEditorBarState(input: ResolveCenterEditorBarInput): CenterEditorBarState {
  const hasProse = input.chapterContent.trim().length > 0;
  const aiError = input.isCurrentChapterResult && !input.aiLoading && input.aiResult.startsWith('错误：')
    ? input.aiResult
    : '';
  const deaiError = input.isCurrentChapterResult && !input.deaiLoading && input.deaiResult.startsWith('错误：')
    ? input.deaiResult
    : '';

  const hasDeaiContent = Boolean(input.deaiBaseText.trim())
    || (Boolean(input.deaiResult.trim()) && !deaiError);
  const hasActiveDeai = input.isCurrentChapterResult && (input.deaiLoading || hasDeaiContent);

  const hasAiContent = Boolean(input.aiResult.trim()) && !aiError;
  const hasActiveAi = input.isCurrentChapterResult && (input.aiLoading || hasAiContent);

  const mode: CenterEditorMode = hasActiveDeai
    ? 'deai'
    : hasActiveAi
      ? 'ai'
      : hasProse
        ? 'prose'
        : 'hidden';

  const showBar = mode !== 'hidden';

  if (mode === 'deai') {
    const canAct = !input.deaiLoading && !deaiError;
    return {
      mode,
      showBar,
      hasProse,
      aiError,
      deaiError,
      showDeaiButton: false,
      showRewriteButton: Boolean(input.deaiBaseText.trim()),
      showAcceptButton: canAct && input.hasDeaiCandidate,
      showAcceptOriginalButton: canAct && input.hasAiCandidate && !aiError,
      showCopyButton: Boolean(input.deaiResult.trim()) && !deaiError,
      showDiscardButton: !input.deaiLoading,
    };
  }

  if (mode === 'ai') {
    const canAct = !input.aiLoading && !aiError;
    return {
      mode,
      showBar,
      hasProse,
      aiError,
      deaiError,
      showDeaiButton: canAct && hasAiContent,
      showRewriteButton: !input.aiLoading,
      showAcceptButton: canAct && input.hasAiCandidate,
      showAcceptOriginalButton: false,
      showCopyButton: hasAiContent,
      showDiscardButton: !input.aiLoading,
    };
  }

  if (mode === 'prose') {
    return {
      mode,
      showBar,
      hasProse,
      aiError,
      deaiError,
      showDeaiButton: true,
      showRewriteButton: false,
      showAcceptButton: false,
      showAcceptOriginalButton: false,
      showCopyButton: false,
      showDiscardButton: false,
    };
  }

  return {
    mode: 'hidden',
    showBar: false,
    hasProse,
    aiError,
    deaiError,
    showDeaiButton: false,
    showRewriteButton: false,
    showAcceptButton: false,
    showAcceptOriginalButton: false,
    showCopyButton: false,
    showDiscardButton: false,
  };
}
