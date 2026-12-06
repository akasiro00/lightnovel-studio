import React, { useState, useRef, useEffect } from 'react';
import { Project, Chapter } from '../types';
import { newChapter, newVolume } from '../storage';
import { orderChapters } from '../planning';
import { useAIActivity } from './AIActivity';
import { continueWriting, generateDialogue, generateScene, rewriteSelection } from '../generation';
import { Plus, Wand2, MessageSquare, Loader2, BookOpen, PenLine, ChevronRight, Copy, Check, Trash2, Download, Maximize2, Minimize2, History, Sparkles, Database, ArrowRight, X } from 'lucide-react';
import { useProjectSession } from '../store/ProjectStoreContext';
import { createChapterContentCandidate } from '../services/ai-candidate-helpers';
import { candidateService } from '../services/candidate-service';
import { memoryService } from '../services/memory-service';
import { taskRunner } from '../services/task-runner';
import { versionService } from '../services/version-service';
import { applySelectionReplacement, computeCompactDiff } from '../utils/text-diff';
import VersionHistory from './VersionHistory';

interface Props { project: Project; onChange: (p: Project) => void; onNavigate?: (view: string) => void; }

type AIMode = 'continue' | 'dialogue' | 'scene' | 'rewrite';
interface TextSelection { start: number; end: number; text: string; }

export default function WritingPanel({ project, onChange, onNavigate }: Props) {
  const activity = useAIActivity();
  const session = useProjectSession();
  const [selectedId, setSelectedId] = useState<string | null>(project.chapters[0]?.id ?? null);
  const [aiMode, setAiMode] = useState<AIMode>('continue');
  const [aiInput, setAiInput] = useState('');
  const [aiCharName, setAiCharName] = useState('');
  const [aiSceneId, setAiSceneId] = useState('');
  const [povEntityId, setPovEntityId] = useState('');
  const [disclosure, setDisclosure] = useState<'pov_only' | 'pov_plus_tagged' | 'omniscient'>('omniscient');
  const [aiResult, setAiResult] = useState('');
  const [resultChapterId, setResultChapterId] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [immersive, setImmersive] = useState(false);
  const [candidateId, setCandidateId] = useState<string>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selection, setSelection] = useState<TextSelection | null>(null);
  const [rewriteOriginal, setRewriteOriginal] = useState('');
  const [extractingMemory, setExtractingMemory] = useState(false);
  const [memoryNotice, setMemoryNotice] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void session.saveNow().catch(session.onError);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session]);

  const selected = project.chapters.find(c => c.id === selectedId);
  const totalWords = project.chapters.reduce((s, c) => s + c.wordCount, 0);

  const captureSelection = () => {
    const el = textareaRef.current;
    if (!el) return;
    const { selectionStart, selectionEnd, value } = el;
    if (selectionEnd > selectionStart) {
      const text = value.slice(selectionStart, selectionEnd);
      if (text.trim()) {
        setSelection({ start: selectionStart, end: selectionEnd, text });
        return;
      }
    }
    if (aiMode !== 'rewrite') setSelection(null);
  };

  const addChapter = () => {
    const volume = project.volumes.find(v => v.id === selected?.volumeId) || project.volumes[0] || newVolume(1);
    const ch = newChapter(project.chapters.length + 1, volume.id);
    const updated = { ...project, volumes: project.volumes.length ? project.volumes : [volume], chapters: [...project.chapters, ch] };
    onChange({ ...updated, chapters: orderChapters(updated) });
    setSelectedId(ch.id);
  };

  const deleteChapter = (id: string) => {
    if (!window.confirm('确定删除这一章？已有正文版本仍可从备份与版本记录中恢复。')) return;
    const chapters = project.chapters
      .filter(c => c.id !== id)
      .map((c, i) => ({ ...c, number: i + 1 }));
    onChange({ ...project, chapters });
    setSelectedId(chapters[0]?.id ?? null);
  };

  const updateContent = (content: string) => {
    if (!selected) return;
    const wordCount = content.replace(/\s/g, '').length;
    if (selection && content.slice(selection.start, selection.end) !== selection.text) {
      setSelection(null);
    }
    onChange({ ...project, chapters: project.chapters.map(c => c.id === selected.id ? { ...c, content, wordCount } : c) });
  };

  const exportTxt = () => {
    const content = project.chapters
      .filter(c => c.content)
      .map(c => {
        const volume = project.volumes.find(v => v.id === c.volumeId);
        const firstInVolume = project.chapters.find(ch => ch.volumeId === c.volumeId && ch.content)?.id === c.id;
        return `${firstInVolume && volume ? `第${volume.number}卷　${volume.title}\n\n` : ''}第${c.number}章　${c.title}\n\n${c.content}`;
      })
      .join('\n\n\n');
    if (!content) { alert('暂无正文内容可导出'); return; }
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${project.title}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const runAI = async () => {
    if (!selected) return;
    const release = activity.begin();
    if (!release) return;
    setResultChapterId(selected.id);
    setAiLoading(true); setAiResult(''); setCandidateId(undefined); setRewriteOriginal('');
    try {
      await session.saveNow();
      const volume = project.volumes.find(v => v.id === selected.volumeId);
      if (selected.outlineStale || volume?.outlineStale) throw new Error('上层规划已修改，请先在卷纲和章纲模块复核后再生成');
      const onDelta = (_delta: string, accumulated: string) => setAiResult(accumulated);
      let result = '';
      if (aiMode === 'continue') {
        result = await continueWriting(project, selected, aiInput, disclosure, aiSceneId || undefined, povEntityId || undefined, onDelta);
      } else if (aiMode === 'dialogue') {
        const charName = aiCharName || project.characters[0]?.name || '';
        if (!charName) throw new Error('请先在角色页添加角色');
        result = await generateDialogue(project, charName, aiInput, selected, disclosure, aiSceneId || undefined, onDelta);
      } else if (aiMode === 'rewrite') {
        if (!selection || !selection.text.trim()) throw new Error('请先在左侧正文框中选中需要改写的片段');
        result = await rewriteSelection(project, selected, selection.text, aiInput, disclosure, aiSceneId || undefined, povEntityId || undefined, onDelta);
      } else {
        result = await generateScene(project, aiInput, selected, disclosure, aiSceneId || undefined, povEntityId || undefined, onDelta);
      }
      setAiResult(result);
      if (aiMode === 'rewrite' && selection) {
        const fullContent = applySelectionReplacement(selected.content, selection.start, selection.end, selection.text, result);
        setRewriteOriginal(selection.text);
        setCandidateId(await createChapterContentCandidate(session, project.id, selected.id, 'rewrite_selection', fullContent, result));
      } else {
        const fullContent = selected.content ? `${selected.content}\n\n${result}` : result;
        setCandidateId(await createChapterContentCandidate(session, project.id, selected.id, aiMode, fullContent, result));
      }
    } catch (e: any) {
      setAiResult('错误：' + e.message);
    } finally { setAiLoading(false); release(); }
  };

  const insertResult = async () => {
    if (!selected || !candidateId || selected.id !== resultChapterId || aiResult.startsWith('错误：')) return;
    try {
      await session.runExclusive(async () => {
        await session.saveNow();
        await candidateService.accept(candidateId);
        await session.reload();
      });
      setAiResult(''); setCandidateId(undefined); setSelection(null); setRewriteOriginal('');
    } catch (error) { session.onError(error); }
  };

  const extractChapterMemory = async () => {
    if (!selected || !selected.content.trim()) return;
    const release = activity.begin();
    if (!release) return;
    setExtractingMemory(true);
    setMemoryNotice('');
    try {
      const version = await session.runExclusive(async () => {
        await session.saveNow();
        const latestProject = session.getCurrent();
        const latestChapter = latestProject?.chapters.find(c => c.id === selected.id) ?? selected;
        const current = latestChapter.currentVersionId
          ? await versionService.getById(latestChapter.currentVersionId)
          : undefined;
        if (current && current.content === latestChapter.content) return current;
        const versionId = await versionService.createSnapshot(project.id, selected.id, 'manual_snapshot', '记忆提取前快照');
        await session.reload();
        const created = await versionService.getById(versionId);
        if (!created) throw new Error('无法读取已创建的章节版本快照');
        return created;
      });
      const snapshot = await memoryService.getSnapshot(project.id);
      const result = await taskRunner.run('memory_extract', {
        documentVersionId: version.id,
        chapterId: version.chapterId,
        content: version.content,
        entities: snapshot.entities.map(entity => ({ id: entity.id, type: entity.type, name: entity.canonicalName })),
        confirmedFacts: snapshot.facts.filter(fact => fact.status === 'confirmed'),
      }, { projectId: project.id, signal: release.signal }, { targetType: 'memory', targetId: version.id, baseVersionId: version.id });
      const count = (result.output as { proposals: unknown[] }).proposals.length;
      setMemoryNotice(`已从第${selected.number}章提取 ${count} 条记忆候选，请到候选审核中确认后入库。`);
    } catch (error) {
      if (!release.signal.aborted) session.onError(error);
    } finally {
      setExtractingMemory(false);
      release();
    }
  };

  const copyResult = async () => {
    await navigator.clipboard.writeText(aiResult);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const aiModes = [
    { key: 'continue' as AIMode, label: '续写', icon: PenLine, placeholder: '输入续写方向（可留空自动续写）……' },
    { key: 'rewrite' as AIMode, label: '改写', icon: Sparkles, placeholder: '输入改写要求（如：强化感官描写、节奏更紧凑、语气更克制）……' },
    { key: 'dialogue' as AIMode, label: '对话', icon: MessageSquare, placeholder: '描述情境：角色正在经历什么，情绪状态……' },
    { key: 'scene' as AIMode, label: '场景', icon: Wand2, placeholder: '描述场景：地点、时间、发生了什么、氛围……' },
  ];
  const rewriteDiff = !aiLoading && aiMode === 'rewrite' && rewriteOriginal && aiResult && !aiResult.startsWith('错误：')
    ? computeCompactDiff(rewriteOriginal, aiResult, 60)
    : undefined;

  return (
    <div inert={aiLoading} style={{ display: 'flex', height: '100%', position: 'relative' }}>

      {/* 章节列表（沉浸模式隐藏） */}
      {!immersive && (
        <div style={{ width: 168, flexShrink: 0, borderRight: '1px solid #ede9e3', background: '#fafaf9', display: 'flex', flexDirection: 'column' }}>
          <div style={{ padding: '12px', borderBottom: '1px solid #ede9e3', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <p style={{ fontSize: 12, fontWeight: 500, color: '#78716c' }}>章节</p>
              <p style={{ fontSize: 11, color: '#c4bfbb', marginTop: 2 }}>{totalWords.toLocaleString()} 字</p>
            </div>
            <button aria-label="添加正文章节" onClick={addChapter} style={{ padding: 4, border: 'none', background: 'transparent', cursor: 'pointer', color: '#e11d5a' }}>
              <Plus size={14} />
            </button>
          </div>
          <div style={{ flex: 1, overflow: 'auto', padding: '6px' }} className="scrollbar-thin">
            {project.chapters.length === 0 && <p style={{ fontSize: 12, color: '#d6d3d1', textAlign: 'center', marginTop: 24 }}>点击 + 新建章节</p>}
            {project.chapters.map((ch, i) => (
              <React.Fragment key={ch.id}>
              {(i === 0 || project.chapters[i - 1].volumeId !== ch.volumeId) && <p className="text-xs text-stone-500 px-2 py-3 font-medium">第{project.volumes.find(v => v.id === ch.volumeId)?.number}卷 · {project.volumes.find(v => v.id === ch.volumeId)?.title}</p>}
              <div
                onClick={() => { setSelectedId(ch.id); setAiResult(''); setResultChapterId(null); setCandidateId(undefined); setSelection(null); setRewriteOriginal(''); setMemoryNotice(''); }}
                className="chapter-card"
                style={{
                  background: selectedId === ch.id ? 'rgba(225,29,90,0.08)' : undefined,
                  boxShadow: selectedId === ch.id ? 'inset 3px 0 0 #e11d5a' : undefined,
                  position: 'relative',
                }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                  <p style={{ fontSize: 12, fontWeight: 500, color: selectedId === ch.id ? '#e11d5a' : '#44403c', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {ch.title}
                  </p>
                  <button onClick={e => { e.stopPropagation(); deleteChapter(ch.id); }}
                    style={{ padding: 2, border: 'none', background: 'transparent', cursor: 'pointer', color: '#d6d3d1', flexShrink: 0, opacity: 0 }}
                    className="delete-btn">
                    <Trash2 size={11} />
                  </button>
                </div>
                <p style={{ fontSize: 11, color: '#a8a29e', marginTop: 2 }}>{ch.wordCount.toLocaleString()} 字</p>
              </div>
              </React.Fragment>
            ))}
          </div>
        </div>
      )}

      {/* 写作区 */}
      {selected ? (
        <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
          {/* 正文编辑器 */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', background: '#fff' }}>
            <div style={{ padding: '12px 32px', borderBottom: '1px solid #f5f5f4', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
              <h2 style={{ fontSize: 14, fontWeight: 600, color: '#1c1917' }}>第{selected.number}章　{selected.title}</h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 12, color: '#a8a29e' }}>{selected.wordCount.toLocaleString()} 字</span>
                {selection && (
                  <button onClick={() => { setAiOpen(true); setAiMode('rewrite'); }}
                    title="对当前选中的正文片段进行局部改写"
                    style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px', border: '1px solid #ffc7d8', borderRadius: 8, background: '#fff1f5', color: '#e11d5a', fontSize: 12, cursor: 'pointer' }}>
                    <Sparkles size={12} /> 改写选区（{selection.text.replace(/\s/g, '').length} 字）
                  </button>
                )}
                <button onClick={() => onChange({ ...project, chapters: project.chapters.map(chapter => chapter.id === selected.id
                  ? { ...chapter, status: chapter.status === 'complete' ? 'draft' : 'complete' } : chapter) })}
                  title={selected.status === 'complete' ? '继续编辑本章' : '将本章标记为完稿'}
                  style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px', border: '1px solid #ede9e3', borderRadius: 8, background: selected.status === 'complete' ? '#ecfdf5' : '#fff', color: selected.status === 'complete' ? '#047857' : '#78716c', fontSize: 12, cursor: 'pointer' }}>
                  <Check size={12} /> {selected.status === 'complete' ? '已完稿' : '标记完稿'}
                </button>
                <button onClick={exportTxt} title="导出全文 TXT"
                  style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px', border: '1px solid #ede9e3', borderRadius: 8, background: '#fff', color: '#78716c', fontSize: 12, cursor: 'pointer' }}>
                  <Download size={12} /> 导出
                </button>
                <button onClick={() => void extractChapterMemory()} disabled={aiLoading || extractingMemory || !selected.content.trim()} title="从当前章节提取记忆候选"
                  style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px', border: '1px solid #ede9e3', borderRadius: 8, background: '#fff', color: '#78716c', fontSize: 12, cursor: 'pointer', opacity: !selected.content.trim() ? 0.5 : 1 }}>
                  {extractingMemory ? <Loader2 size={12} className="animate-spin" /> : <Database size={12} />} 提取记忆
                </button>
                <button onClick={() => setHistoryOpen(true)} title="查看版本历史"
                  style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px', border: '1px solid #ede9e3', borderRadius: 8, background: '#fff', color: '#78716c', fontSize: 12, cursor: 'pointer' }}>
                  <History size={12} /> 版本
                </button>
                <button onClick={() => setImmersive(!immersive)} title="沉浸模式"
                  style={{ padding: '5px 8px', border: '1px solid #ede9e3', borderRadius: 8, background: '#fff', color: '#78716c', cursor: 'pointer', display: 'flex', alignItems: 'center' }}>
                  {immersive ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
                </button>
                <button onClick={() => setAiOpen(!aiOpen)}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 4, padding: '5px 10px',
                    border: `1px solid ${aiOpen ? '#ffc7d8' : '#ede9e3'}`, borderRadius: 8,
                    background: aiOpen ? '#fff1f5' : '#fff', color: aiOpen ? '#e11d5a' : '#78716c',
                    fontSize: 12, cursor: 'pointer',
                  }}>
                  <Wand2 size={12} /> AI 助手
                </button>
              </div>
            </div>
            {memoryNotice && (
              <div role="status" style={{ padding: '8px 32px', background: '#ecfdf5', borderBottom: '1px solid #a7f3d0', color: '#065f46', fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span>{memoryNotice}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {onNavigate && (
                    <button onClick={() => onNavigate('candidates')} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 6, border: '1px solid #6ee7b7', background: '#fff', color: '#047857', fontSize: 12, cursor: 'pointer' }}>
                      前往候选审核 <ArrowRight size={11} />
                    </button>
                  )}
                  <button onClick={() => setMemoryNotice('')} title="关闭提示" style={{ border: 'none', background: 'transparent', color: '#047857', cursor: 'pointer', display: 'flex' }}><X size={13} /></button>
                </div>
              </div>
            )}
            <div style={{ flex: 1, padding: '32px 64px', overflow: 'auto', maxWidth: 900, margin: '0 auto', width: '100%' }} className="scrollbar-thin">
              <textarea
                ref={textareaRef}
                value={selected.content}
                onChange={e => updateContent(e.target.value)}
                onSelect={captureSelection}
                onMouseUp={captureSelection}
                onKeyUp={captureSelection}
                placeholder={'　　开始写作……\n\n　　每段首行缩进，保持第三人称过去时，善用五感描写。'}
                className="writing-area"
                style={{ width: '100%', minHeight: 'calc(100vh - 200px)', resize: 'none', background: 'transparent', border: 'none', outline: 'none', color: '#1c1917' }}
              />
            </div>
          </div>

          {/* AI 助手面板 */}
          {aiOpen && (
            <div style={{ width: 300, flexShrink: 0, borderLeft: '1px solid #ede9e3', background: '#fafaf9', display: 'flex', flexDirection: 'column' }} className="animate-fade-in">
              <div style={{ padding: '12px 16px', borderBottom: '1px solid #ede9e3' }}>
                <p style={{ fontSize: 13, fontWeight: 600, color: '#1c1917', marginBottom: 10 }}>AI 写作助手</p>
                <div style={{ display: 'flex', gap: 4 }}>
                  {aiModes.map(m => {
                    const MIcon = m.icon;
                    return (
                      <button key={m.key} onClick={() => { setAiMode(m.key); setAiInput(''); }}
                        style={{
                          flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4,
                          padding: '6px 4px', borderRadius: 8, fontSize: 12, border: 'none', cursor: 'pointer',
                          background: aiMode === m.key ? '#e11d5a' : '#fff',
                          color: aiMode === m.key ? '#fff' : '#78716c',
                          boxShadow: aiMode === m.key ? 'none' : 'inset 0 0 0 1px #ede9e3',
                        }}>
                        <MIcon size={11} />{m.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div style={{ padding: '12px 16px', borderBottom: '1px solid #ede9e3' }}>
                {!!selected.scenes?.length && <div style={{ marginBottom: 8 }}>
                  <label style={{ display: 'block', fontSize: 11, color: '#a8a29e', marginBottom: 4 }}>目标场景</label>
                  <select value={aiSceneId} onChange={event => {
                    const sceneId = event.target.value;
                    const scene = selected.scenes.find(item => item.id === sceneId);
                    setAiSceneId(sceneId);
                    setPovEntityId(scene?.povEntityId || '');
                    setDisclosure(scene?.povEntityId ? 'pov_plus_tagged' : 'omniscient');
                  }} className="field-input" style={{ fontSize: 12, padding: '6px 10px' }}>
                    <option value="">自动选择</option>{selected.scenes.map(scene => <option key={scene.id} value={scene.id}>{scene.title || '未命名场景'}</option>)}
                  </select>
                </div>}
                <div style={{ marginBottom: 8 }}>
                  <label style={{ display: 'block', fontSize: 11, color: '#a8a29e', marginBottom: 4 }}>视角角色</label>
                  <select value={povEntityId} onChange={event => {
                    const value = event.target.value; setPovEntityId(value);
                    if (!value) setDisclosure('omniscient');
                    else if (disclosure === 'omniscient') setDisclosure('pov_plus_tagged');
                  }} className="field-input" style={{ fontSize: 12, padding: '6px 10px' }}>
                    <option value="">全知/未指定</option>{project.characters.map(character => <option key={character.id} value={character.id}>{character.name}</option>)}
                  </select>
                </div>
                <div style={{ marginBottom: 8 }}>
                  <label style={{ display: 'block', fontSize: 11, color: '#a8a29e', marginBottom: 4 }}>知识披露</label>
                  <select value={disclosure} onChange={event => setDisclosure(event.target.value as typeof disclosure)} className="field-input" style={{ fontSize: 12, padding: '6px 10px' }}>
                    <option value="pov_only">严格限知</option><option value="pov_plus_tagged">限知 + 伏笔边界</option><option value="omniscient">全知</option>
                  </select>
                </div>
                {aiMode === 'rewrite' && (
                  <div style={{ marginBottom: 8, padding: '8px 10px', borderRadius: 8, background: '#fff', border: '1px solid #ede9e3' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ fontSize: 11, color: '#78716c', fontWeight: 500 }}>
                        {selection ? `已锁定选区（${selection.text.replace(/\s/g, '').length} 字）` : '未选中正文片段'}
                      </span>
                      {selection && (
                        <button onClick={() => setSelection(null)} style={{ border: 'none', background: 'transparent', fontSize: 11, color: '#a8a29e', cursor: 'pointer' }}>
                          清除
                        </button>
                      )}
                    </div>
                    <p style={{ fontSize: 11, color: selection ? '#57534e' : '#a8a29e', lineHeight: 1.5, maxHeight: 54, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {selection ? selection.text : '请在左侧正文编辑框中用鼠标或键盘选中要局部改写的段落。'}
                    </p>
                  </div>
                )}
                {aiMode === 'dialogue' && (
                  <div style={{ marginBottom: 8 }}>
                    <label style={{ display: 'block', fontSize: 11, color: '#a8a29e', marginBottom: 4 }}>说话角色</label>
                    <select value={aiCharName || project.characters[0]?.name || ''}
                      onChange={e => setAiCharName(e.target.value)} className="field-input" style={{ fontSize: 12, padding: '6px 10px' }}>
                      {project.characters.length === 0
                        ? <option>（请先添加角色）</option>
                        : project.characters.map(c => <option key={c.id} value={c.name}>{c.name}（{c.role}）</option>)
                      }
                    </select>
                  </div>
                )}
                <textarea value={aiInput} onChange={e => setAiInput(e.target.value)} rows={3}
                  placeholder={aiModes.find(m => m.key === aiMode)?.placeholder}
                  className="field-input scrollbar-thin" style={{ resize: 'none', fontSize: 12, lineHeight: 1.7 }} />
                <button onClick={runAI} disabled={aiLoading} className="btn-primary" style={{ marginTop: 8, width: '100%', justifyContent: 'center', fontSize: 13 }}>
                  {aiLoading ? <><Loader2 size={13} className="animate-spin" /> 生成中…</> : <><Wand2 size={13} /> 生成</>}
                </button>
              </div>

              <div style={{ flex: 1, overflow: 'auto', padding: '12px 16px' }} className="scrollbar-thin">
                {aiResult ? (
                  <div className="animate-fade-in">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                      <span style={{ fontSize: 11, color: '#a8a29e' }}>{aiLoading ? '流式生成中…' : rewriteDiff ? '改写对比' : '生成结果'}</span>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button onClick={copyResult} style={{ padding: '3px 8px', border: '1px solid #ede9e3', borderRadius: 6, background: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: '#78716c' }}>
                          {copied ? <Check size={11} style={{ color: '#22c55e' }} /> : <Copy size={11} />}
                          {copied ? '已复制' : '复制'}
                        </button>
                        {!aiLoading && candidateId && !aiResult.startsWith('错误：') && (
                          <button onClick={() => void insertResult()} style={{ padding: '3px 8px', border: '1px solid #ffc7d8', borderRadius: 6, background: '#fff1f5', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 3, fontSize: 11, color: '#e11d5a' }}>
                            <ChevronRight size={11} /> {aiMode === 'rewrite' ? '接受替换' : '接受'}
                          </button>
                        )}
                      </div>
                    </div>
                    {rewriteDiff ? (
                      <div className="writing-area" style={{ fontSize: 12, color: '#44403c', background: '#fff', borderRadius: 10, padding: '12px', border: '1px solid #ede9e3', whiteSpace: 'pre-wrap', lineHeight: 2 }}>
                        <span>{rewriteDiff.prefix}</span>
                        {rewriteDiff.removed && <del style={{ background: '#fee2e2', color: '#991b1b' }}>{rewriteDiff.removed}</del>}
                        {rewriteDiff.added && <ins style={{ background: '#dcfce7', color: '#166534', textDecoration: 'none' }}>{rewriteDiff.added}</ins>}
                        <span>{rewriteDiff.suffix}</span>
                      </div>
                    ) : (
                      <div className="writing-area" style={{ fontSize: 12, color: '#44403c', background: '#fff', borderRadius: 10, padding: '12px', border: '1px solid #ede9e3', whiteSpace: 'pre-wrap', lineHeight: 2 }}>
                        {aiResult}
                      </div>
                    )}
                  </div>
                ) : (
                  <div style={{ textAlign: 'center', color: '#d6d3d1', marginTop: 32 }}>
                    <Wand2 size={28} style={{ margin: '0 auto 8px', opacity: 0.4 }} />
                    <p style={{ fontSize: 12 }}>选择模式，输入指令<br />生成内容后可直接插入正文</p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#d6d3d1', flexDirection: 'column', gap: 12 }}>
          <PenLine size={40} style={{ opacity: 0.3 }} />
          <p style={{ fontSize: 14 }}>从左侧选择章节，或点击 + 新建</p>
          <button onClick={exportTxt} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 16px', border: '1px solid #ede9e3', borderRadius: 10, background: '#fff', color: '#78716c', fontSize: 13, cursor: 'pointer', marginTop: 8 }}>
            <Download size={13} /> 导出全文 TXT
          </button>
        </div>
      )}

      <style>{`
        .chapter-card:hover .delete-btn { opacity: 1 !important; }
      `}</style>
      {historyOpen && selected && <VersionHistory chapterId={selected.id} onClose={() => setHistoryOpen(false)} />}
    </div>
  );
}
