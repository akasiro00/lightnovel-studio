import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MessageSquare,
  Plus,
  Send,
  Trash2,
  Sparkles,
  Check,
  Copy,
  Loader2,
  Wand2,
  X,
  ArrowRight,
} from 'lucide-react';
import type { Project } from '../types';
import {
  chatStore,
  type ChatMessageRecord,
  type ChatScope,
  type ChatScopeKind,
  type ChatSessionRecord,
} from '../database/chat-store';
import { genChat } from '../llm';
import { allowsCollaboration } from '../services/collaboration';
import { useAIActivity } from './AIActivity';
import ModuleModelPicker from './ModuleModelPicker';
import { useProjectSession } from '../store/ProjectStoreContext';
import { candidateService } from '../services/candidate-service';
import { db } from '../database/db';
import { captureWritingBase, saveDraftCandidate } from '../services/ai-candidate-helpers';
import { deaiPolish, type DeaiPolishResult } from '../services/deai-service';
import {
  buildChatSystemPrompt,
  stageChatApplication,
  type ChatApplyTarget,
  type StagedChatApplication,
} from '../services/chat-service';
import { computeParagraphDiff } from '../utils/text-diff';

interface Props {
  project: Project;
  initialScope?: ChatScope;
  onConsumeInitialScope?: () => void;
}

const SCOPE_LABELS: Record<ChatScopeKind, string> = {
  project: '全书总纲',
  world: '世界观设定',
  character: '角色档案',
  volume: '分卷规划',
  chapter: '章节正文',
};

const QUICK_PROMPTS = [
  '先别急着写正文，帮我梳理当前设定的矛盾或薄弱点，给 3 个改进方向。',
  '这场戏的核心冲突不够痛，如何设计反转和代价，对比 2 种写法利弊？',
  '分析主要角色在这里的动机和反应是否合理，有没有崩人设风险？',
];

function inferTitleFromMessage(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, 18) + (clean.length > 18 ? '…' : '') : '新创作讨论';
}

export default function ChatPanel({ project, initialScope, onConsumeInitialScope }: Props) {
  const activity = useAIActivity();
  const session = useProjectSession();

  const [sessions, setSessions] = useState<ChatSessionRecord[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [streamingReply, setStreamingReply] = useState('');
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  const [applyOpen, setApplyOpen] = useState(false);
  const [applyMessagesSnapshot, setApplyMessagesSnapshot] = useState<ChatMessageRecord[]>([]);
  const [applyKind, setApplyKind] = useState<ChatApplyTarget['kind']>('chapter_append');
  const [applyChapterId, setApplyChapterId] = useState(project.chapters[0]?.id ?? '');
  const [applyVolumeId, setApplyVolumeId] = useState(project.volumes[0]?.id ?? '');
  const [applyCharacterId, setApplyCharacterId] = useState(project.characters[0]?.id ?? '');
  const [applyNote, setApplyNote] = useState('');
  const [staging, setStaging] = useState(false);
  const [staged, setStaged] = useState<StagedChatApplication | null>(null);
  const [deaiState, setDeaiState] = useState<{
    loading: boolean;
    result?: DeaiPolishResult;
    candidateId?: string;
    streamText?: string;
  }>({ loading: false });
  const [applying, setApplying] = useState(false);
  const [applySuccess, setApplySuccess] = useState('');

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const activeSession = useMemo(
    () => sessions.find(item => item.id === activeId) ?? null,
    [sessions, activeId],
  );

  useEffect(() => {
    let alive = true;
    setLoadingSessions(true);
    void (async () => {
      try {
        let list = await chatStore.listByProject(project.id);
        if (initialScope) {
          const targetChapter = initialScope.kind === 'chapter'
            ? project.chapters.find(c => c.id === initialScope.targetId)
            : undefined;
          const title = targetChapter
            ? `讨论第${targetChapter.number}章 · ${targetChapter.title}`
            : `讨论 · ${SCOPE_LABELS[initialScope.kind]}`;
          const created = await chatStore.create(project.id, { title, scope: initialScope });
          list = [created, ...list];
          onConsumeInitialScope?.();
        } else if (!list.length) {
          const created = await chatStore.create(project.id, { title: '全书构思讨论', scope: { kind: 'project' } });
          list = [created];
        }
        if (!alive) return;
        setSessions(list);
        setActiveId(list[0]?.id ?? null);
      } catch (err) {
        if (alive) setErrorMsg(err instanceof Error ? err.message : '读取讨论记录失败');
      } finally {
        if (alive) setLoadingSessions(false);
      }
    })();
    return () => { alive = false; };
  }, [project.id]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeSession?.messages.length, streamingReply]);

  const updateSessionRecord = async (next: ChatSessionRecord) => {
    const saved = await chatStore.save(next);
    setSessions(prev => [saved, ...prev.filter(item => item.id !== saved.id)]);
    return saved;
  };

  const createNewChat = async (scope: ChatScope = { kind: 'project' }) => {
    const created = await chatStore.create(project.id, {
      title: `讨论 · ${SCOPE_LABELS[scope.kind]}`,
      scope,
    });
    setSessions(prev => [created, ...prev]);
    setActiveId(created.id);
    setErrorMsg('');
  };

  const deleteChat = async (sessionId: string) => {
    if (!window.confirm('确认删除这段创作讨论记录？')) return;
    await chatStore.remove(project.id, sessionId);
    const remaining = sessions.filter(item => item.id !== sessionId);
    if (!remaining.length) {
      const created = await chatStore.create(project.id, { title: '全书构思讨论', scope: { kind: 'project' } });
      setSessions([created]);
      setActiveId(created.id);
    } else {
      setSessions(remaining);
      if (activeId === sessionId) setActiveId(remaining[0].id);
    }
  };

  const changeScope = async (scope: ChatScope) => {
    if (!activeSession) return;
    await updateSessionRecord({ ...activeSession, scope });
  };

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content || sending || !activeSession) return;
    const { kind, targetId } = activeSession.scope;
    const release = activity.begin(undefined, kind === 'chapter' ? { chapterId: targetId, volumeId: project.chapters.find(c => c.id === targetId)?.volumeId }
      : kind === 'volume' ? { volumeId: targetId } : undefined, undefined, 'review');
    if (!release) return;

    setErrorMsg('');
    if (!textOverride) setInput('');
    const userMessage: ChatMessageRecord = {
      id: crypto.randomUUID(),
      role: 'user',
      content,
      createdAt: Date.now(),
    };
    const isDefaultTitle = activeSession.messages.length === 0
      && (activeSession.title === '新创作讨论' || activeSession.title.startsWith('讨论 ·') || activeSession.title === '全书构思讨论');
    const updatedWithUser: ChatSessionRecord = {
      ...activeSession,
      title: isDefaultTitle ? inferTitleFromMessage(content) : activeSession.title,
      messages: [...activeSession.messages, userMessage],
    };
    await updateSessionRecord(updatedWithUser);

    setSending(true);
    setStreamingReply('');
    try {
      const systemPrompt = buildChatSystemPrompt(project, updatedWithUser.scope);
      const llmMessages = updatedWithUser.messages.slice(-24).map(m => ({
        role: m.role,
        content: m.content,
      }));
      const reply = await genChat(llmMessages, {
        systemPrompt,
        maxTokens: 4096,
        signal: release.signal,
        onDelta: (_delta, accumulated) => setStreamingReply(accumulated),
        moduleKey: 'chat',
      });
      const assistantMessage: ChatMessageRecord = {
        id: crypto.randomUUID(),
        role: 'assistant',
        content: reply.trim(),
        createdAt: Date.now(),
      };
      await updateSessionRecord({
        ...updatedWithUser,
        messages: [...updatedWithUser.messages, assistantMessage],
      });
      setStreamingReply('');
    } catch (err) {
      if (!release.signal.aborted) {
        setErrorMsg(err instanceof Error ? err.message : '发送失败，请重试');
      }
    } finally {
      setSending(false);
      release();
    }
  };

  const openApplyModal = (untilIndex?: number) => {
    if (!activeSession || !activeSession.messages.length) return;
    const sliced = untilIndex !== undefined
      ? activeSession.messages.slice(0, untilIndex + 1)
      : activeSession.messages;
    setApplyMessagesSnapshot(sliced);
    setStaged(null);
    setDeaiState({ loading: false });
    setApplySuccess('');
    setErrorMsg('');

    const scope = activeSession.scope;
    if (scope.kind === 'chapter') {
      setApplyKind('chapter_append');
      setApplyChapterId(scope.targetId || project.chapters[0]?.id || '');
    } else if (scope.kind === 'world') {
      setApplyKind('world');
    } else if (scope.kind === 'character') {
      setApplyKind(scope.targetId ? 'character_update' : 'character_create');
      if (scope.targetId) setApplyCharacterId(scope.targetId);
    } else if (scope.kind === 'volume') {
      setApplyKind('volume_outline');
      setApplyVolumeId(scope.targetId || project.volumes[0]?.id || '');
    } else {
      setApplyKind('story_outline');
    }
    setApplyOpen(true);
  };

  const buildCurrentApplyTarget = (): ChatApplyTarget => {
    if (applyKind === 'chapter_append') return { kind: 'chapter_append', chapterId: applyChapterId };
    if (applyKind === 'chapter_replace') return { kind: 'chapter_replace', chapterId: applyChapterId };
    if (applyKind === 'character_update') return { kind: 'character_update', characterId: applyCharacterId };
    if (applyKind === 'volume_outline') return { kind: 'volume_outline', volumeId: applyVolumeId };
    if (applyKind === 'chapter_outline') return { kind: 'chapter_outline', chapterId: applyChapterId };
    if (applyKind === 'character_create') return { kind: 'character_create' };
    if (applyKind === 'world') return { kind: 'world' };
    return { kind: 'story_outline' };
  };

  const handleStageApplication = async () => {
    const release = activity.begin(undefined, applyKind.startsWith('chapter_') ? { chapterId: applyChapterId, volumeId: project.chapters.find(c => c.id === applyChapterId)?.volumeId }
      : applyKind === 'volume_outline' ? { volumeId: applyVolumeId } : undefined, undefined, applyKind === 'chapter_append' || applyKind === 'chapter_replace' ? 'draft' : 'plan');
    if (!release) return;
    setStaging(true);
    setStaged(null);
    setDeaiState({ loading: false });
    setApplySuccess('');
    setErrorMsg('');
    try {
      const target = buildCurrentApplyTarget();
      const result = await stageChatApplication({
        project,
        session,
        messages: applyMessagesSnapshot,
        target,
        extraNote: applyNote,
        signal: release.signal,
      });
      setStaged(result);
    } catch (err) {
      if (!release.signal.aborted) {
        setErrorMsg(err instanceof Error ? err.message : '提炼讨论结果失败');
      }
    } finally {
      setStaging(false);
      release();
    }
  };

  const handleDeaiBeforeApply = async () => {
    if (!staged || staged.kind !== 'chapter') return;
    const release = activity.begin(undefined, { chapterId: staged.chapterId, volumeId: project.chapters.find(c => c.id === staged.chapterId)?.volumeId }, undefined, 'draft');
    if (!release) return;
    setDeaiState({ loading: true, streamText: '' });
    try {
      const chapter = project.chapters.find(c => c.id === staged.chapterId);
      if (!chapter) throw new Error('目标章节不存在');
      await session.saveNow();
      const base = await captureWritingBase(project.id, chapter);
      const prior = await db.aiCandidates.get(staged.candidateId);
      if (!prior || prior.projectId !== project.id || prior.targetId !== chapter.id || prior.status !== 'pending'
        || prior.baseVersionId !== base.currentVersionId || prior.baseContentHash !== base.contentHash) throw new Error('原候选已过期，请重新提炼');
      const outcome = await deaiPolish({
        project,
        text: staged.generatedText,
        chapter,
        signal: release.signal,
        onDelta: (_delta, acc) => setDeaiState(prev => ({ ...prev, loading: true, streamText: acc })),
      });
      const fullContent = staged.mode === 'replace'
        ? outcome.polished
        : (chapter?.content.trim() ? `${chapter.content}\n\n${outcome.polished}` : outcome.polished);
      const candidateId = await saveDraftCandidate(session, base, 'chat_apply_deai', fullContent, outcome.polished);
      setDeaiState({ loading: false, result: outcome, candidateId });
    } catch (err) {
      setDeaiState({ loading: false });
      if (!release.signal.aborted) setErrorMsg(err instanceof Error ? err.message : '去 AI 味失败');
    } finally {
      release();
    }
  };

  const handleConfirmApply = async () => {
    if (!staged || applying) return;
    const candidateId = staged.kind === 'chapter' && deaiState.candidateId
      ? deaiState.candidateId
      : staged.candidateId;
    setApplying(true);
    try {
      await session.runExclusive(async () => {
        await session.saveNow();
        await candidateService.accept(candidateId);
        await session.reload();
      });
      if (activeSession) {
        const lastAssistant = [...activeSession.messages].reverse().find(m => m.role === 'assistant');
        if (lastAssistant) {
          const note = staged.kind === 'chapter'
            ? (deaiState.candidateId ? '已去 AI 味并写入章节正文' : '已写入章节正文')
            : `已应用：${staged.summary}`;
          await updateSessionRecord({
            ...activeSession,
            messages: activeSession.messages.map(m => (m.id === lastAssistant.id ? { ...m, appliedNote: note } : m)),
          });
        }
      }
      setApplySuccess('已安全应用到作品并保存版本记录！');
    } catch (err) {
      session.onError(err);
    } finally {
      setApplying(false);
    }
  };

  const scope = activeSession?.scope ?? { kind: 'project' };

  return (
    <div style={{ display: 'flex', height: '100%', background: '#f9f7f4' }}>
      {/* 左侧讨论话题列表 */}
      <aside style={{ width: 224, flexShrink: 0, borderRight: '1px solid #ede9e3', background: '#fafaf9', display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '12px', borderBottom: '1px solid #ede9e3', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: '#57534e' }}>创作讨论记录</span>
          <button
            onClick={() => void createNewChat(scope)}
            title="新建讨论话题"
            style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '4px 8px', borderRadius: 8, border: '1px solid #ffc7d8', background: '#fff1f5', color: '#e11d5a', fontSize: 11, cursor: 'pointer' }}
          >
            <Plus size={12} /> 新讨论
          </button>
        </div>
        <div style={{ flex: 1, overflow: 'auto', padding: 6 }} className="scrollbar-thin">
          {loadingSessions && <p style={{ fontSize: 12, color: '#a8a29e', padding: 12 }}>载入讨论中…</p>}
          {sessions.map(item => {
            const active = item.id === activeId;
            return (
              <div
                key={item.id}
                onClick={() => { setActiveId(item.id); setErrorMsg(''); }}
                style={{
                  padding: '9px 10px',
                  borderRadius: 10,
                  marginBottom: 4,
                  cursor: 'pointer',
                  background: active ? '#fff' : 'transparent',
                  border: active ? '1px solid #fecdd3' : '1px solid transparent',
                  boxShadow: active ? '0 1px 3px rgba(0,0,0,0.04)' : 'none',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                  <p style={{ fontSize: 12, fontWeight: active ? 600 : 400, color: active ? '#be1249' : '#44403c', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                    {item.title}
                  </p>
                  <button
                    onClick={e => { e.stopPropagation(); void deleteChat(item.id); }}
                    title="删除讨论"
                    style={{ border: 'none', background: 'transparent', color: '#a8a29e', cursor: 'pointer', padding: 2 }}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4, fontSize: 10, color: '#a8a29e' }}>
                  <span>{SCOPE_LABELS[item.scope.kind]}</span>
                  <span>{item.messages.length} 条</span>
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      {/* 右侧对话主体 */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', background: '#fff' }}>
        {/* 顶部上下文控制栏 */}
        <div style={{ padding: '10px 20px', borderBottom: '1px solid #ede9e3', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, background: '#fafaf9' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, color: '#78716c', fontWeight: 500 }}>关联上下文：</span>
            <select
              value={scope.kind}
              onChange={e => {
                const kind = e.target.value as ChatScopeKind;
                const defaultTarget = kind === 'chapter'
                  ? project.chapters[0]?.id
                  : kind === 'volume'
                    ? project.volumes[0]?.id
                    : kind === 'character'
                      ? project.characters[0]?.id
                      : undefined;
                void changeScope({ kind, targetId: defaultTarget });
              }}
              className="field-input"
              style={{ fontSize: 12, padding: '5px 10px', width: 'auto' }}
            >
              {(Object.keys(SCOPE_LABELS) as ChatScopeKind[]).map(kind => (
                <option key={kind} value={kind}>{SCOPE_LABELS[kind]}</option>
              ))}
            </select>

            {scope.kind === 'character' && project.characters.length > 0 && (
              <select
                value={scope.targetId ?? ''}
                onChange={e => void changeScope({ kind: 'character', targetId: e.target.value || undefined })}
                className="field-input"
                style={{ fontSize: 12, padding: '5px 10px', width: 'auto' }}
              >
                <option value="">全部角色</option>
                {project.characters.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
            {scope.kind === 'volume' && project.volumes.length > 0 && (
              <select
                value={scope.targetId ?? project.volumes[0]?.id ?? ''}
                onChange={e => void changeScope({ kind: 'volume', targetId: e.target.value })}
                className="field-input"
                style={{ fontSize: 12, padding: '5px 10px', width: 'auto' }}
              >
                {project.volumes.map(v => <option key={v.id} value={v.id}>第{v.number}卷 {v.title}</option>)}
              </select>
            )}
            {scope.kind === 'chapter' && project.chapters.length > 0 && (
              <select
                value={scope.targetId ?? project.chapters[0]?.id ?? ''}
                onChange={e => void changeScope({ kind: 'chapter', targetId: e.target.value })}
                className="field-input"
                style={{ fontSize: 12, padding: '5px 10px', width: 'auto', maxWidth: 260 }}
              >
                {project.chapters.map(c => <option key={c.id} value={c.id}>第{c.number}章 {c.title}</option>)}
              </select>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <ModuleModelPicker moduleKey="chat" compact />
            <button
              onClick={() => openApplyModal()}
              disabled={!activeSession?.messages.some(m => m.role === 'assistant') || sending || !allowsCollaboration(project, 'plan')}
              title={!allowsCollaboration(project, 'plan') ? '编辑陪写模式仅支持讨论与提问，不支持直接应用生成稿件' : '将讨论结论应用到作品'}
              className="btn-primary"
              style={{ fontSize: 12, padding: '6px 12px', opacity: (!activeSession?.messages.some(m => m.role === 'assistant') || !allowsCollaboration(project, 'plan')) ? 0.5 : 1 }}
            >
              <Sparkles size={13} /> 应用讨论结果
            </button>
          </div>
        </div>

        {/* 消息流 */}
        <div style={{ flex: 1, overflow: 'auto', padding: '20px 28px' }} className="scrollbar-thin">
          {errorMsg && (
            <div style={{ marginBottom: 14, padding: '10px 14px', borderRadius: 10, background: '#fff1f2', border: '1px solid #fecdd3', color: '#9f1239', fontSize: 12 }}>
              {errorMsg}
            </div>
          )}

          {(!activeSession || activeSession.messages.length === 0) && !streamingReply && (
            <div style={{ maxWidth: 620, margin: '36px auto', textAlign: 'center', color: '#78716c' }}>
              <MessageSquare size={32} style={{ margin: '0 auto 10px', color: '#e11d5a', opacity: 0.7 }} />
              <p style={{ fontSize: 15, fontWeight: 600, color: '#1c1917' }}>与 AI 编辑一起打磨创作思路</p>
              <p style={{ fontSize: 12, color: '#a8a29e', marginTop: 6, lineHeight: 1.7 }}>
                这里不会强迫一次性抽卡定稿。你可以像和编辑开会一样反复追问、推翻方案、补细节；敲定后点右上角「应用讨论结果」即可精准更新大纲、角色、世界观或写进章节正文（还支持先去 AI 味再写入）。
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 20, textAlign: 'left' }}>
                {QUICK_PROMPTS.map((q, idx) => (
                  <button
                    key={idx}
                    onClick={() => void sendMessage(q)}
                    style={{ padding: '10px 14px', borderRadius: 10, border: '1px solid #ede9e3', background: '#fafaf9', color: '#44403c', fontSize: 12, cursor: 'pointer', textAlign: 'left' }}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div style={{ maxWidth: 780, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
            {activeSession?.messages.map((msg, idx) => (
              <div key={msg.id} style={{ display: 'flex', flexDirection: 'column', alignItems: msg.role === 'user' ? 'flex-end' : 'flex-start' }}>
                <div style={{
                  maxWidth: '86%',
                  padding: '12px 15px',
                  borderRadius: 14,
                  fontSize: 13,
                  lineHeight: 1.75,
                  whiteSpace: 'pre-wrap',
                  background: msg.role === 'user' ? '#fff1f5' : '#fafaf9',
                  border: msg.role === 'user' ? '1px solid #fecdd3' : '1px solid #ede9e3',
                  color: '#1c1917',
                }}>
                  {msg.content}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 5, fontSize: 11, color: '#a8a29e' }}>
                  <span>{msg.role === 'user' ? '作者' : 'AI 编辑'}</span>
                  <button
                    onClick={async () => {
                      await navigator.clipboard.writeText(msg.content);
                      setCopiedMsgId(msg.id);
                      setTimeout(() => setCopiedMsgId(null), 1500);
                    }}
                    style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#78716c', display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11 }}
                  >
                    {copiedMsgId === msg.id ? <Check size={11} style={{ color: '#16a34a' }} /> : <Copy size={11} />}
                    {copiedMsgId === msg.id ? '已复制' : '复制'}
                  </button>
                  {msg.role === 'assistant' && (
                    <button
                      onClick={() => openApplyModal(idx)}
                      style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#e11d5a', display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11 }}
                    >
                      <ArrowRight size={11} /> 应用到此为止的结论
                    </button>
                  )}
                  {msg.appliedNote && (
                    <span style={{ color: '#047857', background: '#ecfdf5', padding: '1px 7px', borderRadius: 6, fontSize: 10 }}>
                      {msg.appliedNote}
                    </span>
                  )}
                </div>
              </div>
            ))}

            {sending && (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
                <div style={{ maxWidth: '86%', padding: '12px 15px', borderRadius: 14, fontSize: 13, lineHeight: 1.75, whiteSpace: 'pre-wrap', background: '#fafaf9', border: '1px solid #ede9e3', color: '#1c1917' }}>
                  {streamingReply || '正在思考回复…'}
                </div>
                <span style={{ fontSize: 11, color: '#a8a29e', marginTop: 5, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <Loader2 size={11} className="animate-spin" /> AI 编辑回复中…
                </span>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>
        </div>

        {/* 底部输入栏 */}
        <div style={{ padding: '12px 24px 16px', borderTop: '1px solid #ede9e3', background: '#fafaf9' }}>
          <div style={{ maxWidth: 780, margin: '0 auto', display: 'flex', gap: 10, alignItems: 'flex-end' }}>
            <textarea
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendMessage();
                }
              }}
              rows={3}
              placeholder="输入你想跟 AI 讨论的问题（Enter 发送，Shift+Enter 换行）…"
              className="field-input scrollbar-thin"
              style={{ flex: 1, resize: 'none', fontSize: 13, lineHeight: 1.6, background: '#fff' }}
            />
            <button
              onClick={() => void sendMessage()}
              disabled={sending || !input.trim()}
              className="btn-primary"
              style={{ padding: '10px 16px', fontSize: 13, height: 42, opacity: sending || !input.trim() ? 0.55 : 1 }}
            >
              {sending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} 发送
            </button>
          </div>
        </div>
      </div>

      {/* 应用讨论结果弹窗 */}
      {applyOpen && (
        <div role="dialog" aria-label="应用讨论结果" style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(28,25,23,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <div style={{ width: '100%', maxWidth: 760, maxHeight: '88vh', background: '#fff', borderRadius: 16, border: '1px solid #ede9e3', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 20px 50px rgba(0,0,0,0.18)' }}>
            <div style={{ padding: '14px 20px', borderBottom: '1px solid #ede9e3', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#fafaf9' }}>
              <div>
                <h3 style={{ fontSize: 15, fontWeight: 600, color: '#1c1917' }}>应用讨论结果到作品</h3>
                <p style={{ fontSize: 12, color: '#78716c', marginTop: 2 }}>先由 AI 从讨论共识中提炼精准补丁，确认对比后再正式写入</p>
              </div>
              <button onClick={() => setApplyOpen(false)} style={{ border: 'none', background: 'transparent', color: '#78716c', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>

            <div style={{ flex: 1, overflow: 'auto', padding: 20 }} className="scrollbar-thin">
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 12, color: '#57534e', marginBottom: 4 }}>应用到哪里</label>
                  <select
                    value={applyKind}
                    onChange={e => { setApplyKind(e.target.value as ChatApplyTarget['kind']); setStaged(null); setDeaiState({ loading: false }); }}
                    className="field-input"
                    style={{ fontSize: 13 }}
                  >
                    <option value="chapter_append">追加到章节正文末尾</option>
                    <option value="chapter_replace">替换整章正文</option>
                    <option value="story_outline">更新故事总纲 / 主题 / 伏笔</option>
                    <option value="world">更新世界观设定</option>
                    <option value="character_update" disabled={!project.characters.length}>更新已有角色档案</option>
                    <option value="character_create">新建角色档案</option>
                    <option value="volume_outline" disabled={!project.volumes.length}>更新分卷卷纲</option>
                    <option value="chapter_outline" disabled={!project.chapters.length}>更新章节章纲</option>
                  </select>
                </div>

                {(applyKind === 'chapter_append' || applyKind === 'chapter_replace' || applyKind === 'chapter_outline') && (
                  <div>
                    <label style={{ display: 'block', fontSize: 12, color: '#57534e', marginBottom: 4 }}>选择目标章节</label>
                    <select value={applyChapterId} onChange={e => setApplyChapterId(e.target.value)} className="field-input" style={{ fontSize: 13 }}>
                      {project.chapters.length === 0
                        ? <option value="">请先在写作台新建章节</option>
                        : project.chapters.map(c => <option key={c.id} value={c.id}>第{c.number}章 {c.title}</option>)}
                    </select>
                  </div>
                )}

                {applyKind === 'volume_outline' && (
                  <div>
                    <label style={{ display: 'block', fontSize: 12, color: '#57534e', marginBottom: 4 }}>选择目标分卷</label>
                    <select value={applyVolumeId} onChange={e => setApplyVolumeId(e.target.value)} className="field-input" style={{ fontSize: 13 }}>
                      {project.volumes.map(v => <option key={v.id} value={v.id}>第{v.number}卷 {v.title}</option>)}
                    </select>
                  </div>
                )}

                {applyKind === 'character_update' && (
                  <div>
                    <label style={{ display: 'block', fontSize: 12, color: '#57534e', marginBottom: 4 }}>选择目标角色</label>
                    <select value={applyCharacterId} onChange={e => setApplyCharacterId(e.target.value)} className="field-input" style={{ fontSize: 13 }}>
                      {project.characters.map(c => <option key={c.id} value={c.id}>{c.name}（{c.role}）</option>)}
                    </select>
                  </div>
                )}
              </div>

              <div style={{ marginBottom: 14 }}>
                <label style={{ display: 'block', fontSize: 12, color: '#57534e', marginBottom: 4 }}>补充聚焦指示（可选）</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    value={applyNote}
                    onChange={e => setApplyNote(e.target.value)}
                    placeholder="例如：采用第 2 个反转方案，保持女主台词冷淡克制…"
                    className="field-input"
                    style={{ flex: 1, fontSize: 12 }}
                  />
                  <button onClick={() => void handleStageApplication()} disabled={staging} className="btn-primary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                    {staging ? <><Loader2 size={13} className="animate-spin" /> 提炼中…</> : <><Wand2 size={13} /> 提炼对比预览</>}
                  </button>
                </div>
              </div>

              {errorMsg && (
                <div style={{ marginBottom: 12, padding: '8px 12px', borderRadius: 8, background: '#fff1f2', color: '#9f1239', fontSize: 12 }}>
                  {errorMsg}
                </div>
              )}

              {staged && staged.kind === 'snapshot' && (
                <div style={{ border: '1px solid #ede9e3', borderRadius: 12, padding: 14, background: '#fafaf9' }}>
                  <p style={{ fontSize: 13, fontWeight: 600, color: '#1c1917', marginBottom: 10 }}>
                    变更预览：{staged.summary}
                  </p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {staged.diffs.map((item, idx) => (
                      <div key={idx} style={{ padding: 10, borderRadius: 8, background: '#fff', border: '1px solid #ede9e3' }}>
                        <p style={{ fontSize: 12, fontWeight: 600, color: '#57534e', marginBottom: 6 }}>{item.label}</p>
                        {item.before && (
                          <div style={{ fontSize: 12, padding: '6px 8px', borderRadius: 6, background: '#fef2f2', color: '#991b1b', marginBottom: 4, whiteSpace: 'pre-wrap' }}>
                            旧值：{item.before}
                          </div>
                        )}
                        <div style={{ fontSize: 12, padding: '6px 8px', borderRadius: 6, background: '#f0fdf4', color: '#166534', whiteSpace: 'pre-wrap' }}>
                          新值：{item.after}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {staged && staged.kind === 'chapter' && (
                <div style={{ border: '1px solid #ede9e3', borderRadius: 12, padding: 14, background: '#fafaf9' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: '#1c1917' }}>
                      正文预览（{staged.mode === 'replace' ? '替换整章' : '追加到末尾'} · {staged.generatedText.replace(/\s/g, '').length} 字）
                    </span>
                    <button
                      onClick={() => void handleDeaiBeforeApply()}
                      disabled={deaiState.loading || applying}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '5px 10px', borderRadius: 8, border: '1px solid #fde68a', background: '#fffbeb', color: '#b45309', fontSize: 12, cursor: 'pointer' }}
                    >
                      {deaiState.loading ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                      {deaiState.result ? '重新去 AI 味' : '先去 AI 味再应用'}
                    </button>
                  </div>

                  {deaiState.loading && (
                    <div style={{ padding: 10, borderRadius: 8, background: '#fff', border: '1px solid #fde68a', fontSize: 12, whiteSpace: 'pre-wrap', lineHeight: 1.8 }}>
                      {deaiState.streamText || '正在去 AI 味润色…'}
                    </div>
                  )}

                  {!deaiState.loading && deaiState.result ? (
                    <div>
                      <div style={{ marginBottom: 8, fontSize: 12, color: '#047857', background: '#ecfdf5', padding: '4px 10px', borderRadius: 8, display: 'inline-block' }}>
                        去 AI 味前后对比：AI 味命中 {deaiState.result.before.totalHits} 处 → {deaiState.result.after.totalHits} 处
                      </div>
                      <div style={{ padding: 10, borderRadius: 8, background: '#fff', border: '1px solid #ede9e3', fontSize: 12, lineHeight: 1.9, whiteSpace: 'pre-wrap' }}>
                        {computeParagraphDiff(staged.generatedText, deaiState.result.polished).map((row, idx) => (
                          <div key={idx} style={{
                            marginBottom: 4,
                            padding: row.kind === 'equal' ? 0 : '2px 6px',
                            borderRadius: 4,
                            background: row.kind === 'removed' ? '#fee2e2' : row.kind === 'added' ? '#dcfce7' : 'transparent',
                            color: row.kind === 'removed' ? '#991b1b' : row.kind === 'added' ? '#166534' : '#44403c',
                            textDecoration: row.kind === 'removed' ? 'line-through' : 'none',
                          }}>
                            {row.text || '\u00A0'}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : !deaiState.loading ? (
                    <div style={{ padding: 12, borderRadius: 8, background: '#fff', border: '1px solid #ede9e3', fontSize: 13, color: '#1c1917', whiteSpace: 'pre-wrap', lineHeight: 1.9 }}>
                      {staged.generatedText}
                    </div>
                  ) : null}
                </div>
              )}

              {applySuccess && (
                <div style={{ marginTop: 12, padding: '10px 14px', borderRadius: 8, background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#065f46', fontSize: 13, fontWeight: 500 }}>
                  {applySuccess}
                </div>
              )}
            </div>

            <div style={{ padding: '12px 20px', borderTop: '1px solid #ede9e3', display: 'flex', justifyContent: 'flex-end', gap: 10, background: '#fafaf9' }}>
              <button onClick={() => setApplyOpen(false)} className="btn-ghost" style={{ fontSize: 13 }}>关闭</button>
              {staged && !applySuccess && (
                <button
                  onClick={() => void handleConfirmApply()}
                  disabled={applying || deaiState.loading}
                  className="btn-primary"
                  style={{ fontSize: 13 }}
                >
                  {applying ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                  {staged.kind === 'chapter' && deaiState.candidateId ? '确认应用去 AI 味正文' : '确认应用到作品'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
