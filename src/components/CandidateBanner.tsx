import React, { useState } from 'react';
import { ArrowRight, Check, Loader2, X } from 'lucide-react';
import { candidateService } from '../services/candidate-service';
import { useProjectSession } from '../store/ProjectStoreContext';

interface Props {
  candidateId?: string;
  message: string;
  tone?: 'success' | 'warning';
  onAccepted?: () => void;
  onNavigateCandidates?: () => void;
  onDismiss?: () => void;
  className?: string;
}

export default function CandidateBanner({
  candidateId,
  message,
  tone = 'success',
  onAccepted,
  onNavigateCandidates,
  onDismiss,
  className = '',
}: Props) {
  const session = useProjectSession();
  const [accepting, setAccepting] = useState(false);
  const [accepted, setAccepted] = useState(false);

  const acceptNow = async () => {
    if (!candidateId || accepting || accepted) return;
    setAccepting(true);
    try {
      await session.runExclusive(async () => {
        await session.saveNow();
        await candidateService.accept(candidateId);
        await session.reload();
      });
      setAccepted(true);
      onAccepted?.();
    } catch (error) {
      session.onError(error);
    } finally {
      setAccepting(false);
    }
  };

  const palette = accepted || tone === 'success'
    ? 'bg-celadon-50 border-celadon-200 text-celadon-700'
    : 'bg-ochre-50 border-ochre-200 text-ochre-700';

  return (
    <div
      role="status"
      className={`border rounded-xl px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-3 ${palette} ${className}`}
    >
      <span className="flex-1 min-w-0 leading-relaxed">
        {accepted ? '已接受并写入作品，现在可以继续下一步或微调。' : message}
      </span>
      <div className="flex items-center gap-2 shrink-0">
        {candidateId && !accepted && (
          <button
            type="button"
            disabled={accepting}
            onClick={() => void acceptNow()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 text-paper-50 text-xs font-medium hover:bg-rose-700 disabled:opacity-60 cursor-pointer transition-colors"
          >
            {accepting ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
            {accepting ? '应用中…' : '立即接受并生效'}
          </button>
        )}
        {onNavigateCandidates && !accepted && (
          <button
            type="button"
            onClick={onNavigateCandidates}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-paper-50 border border-paper-300 text-stone-700 text-xs hover:bg-paper-200 cursor-pointer transition-colors"
          >
            前往候选审核 <ArrowRight size={11} />
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            aria-label="关闭提示"
            onClick={onDismiss}
            className="p-1 text-stone-400 hover:text-stone-700 cursor-pointer"
          >
            <X size={14} />
          </button>
        )}
      </div>
    </div>
  );
}
