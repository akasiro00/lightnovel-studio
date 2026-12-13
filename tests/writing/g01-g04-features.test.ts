import { describe, it, expect, beforeEach } from 'vitest';
import { suggestOfflineNames } from '../../src/utils/name-suggestions';
import { analyzeStyleSample, clearStyleProfile, loadStyleProfile, saveStyleProfile } from '../../src/services/style-profile';
import { buildVersionProvenanceChain } from '../../src/services/provenance-service';
import { buildIllustrationPrompt } from '../../src/services/illustration-prompt';
import { newCharacter } from '../../src/storage';
import type { AICandidate, DocumentVersion } from '../../src/v2-types';

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, String(value)); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => { store.clear(); },
    },
  });
}

describe('G01-G04 features', () => {
  beforeEach(() => {
    installMemoryLocalStorage();
    localStorage.clear();
  });

  it('G01: suggests offline zh/ja names and excludes existing names and aliases', () => {
    const zh = suggestOfflineNames({
      lang: 'zh',
      style: 'modern',
      existingNames: ['林清歌', '苏晚晴'],
      existingAliases: ['陆修远（阿远）'],
      count: 6,
      seed: 1,
    });
    expect(zh.length).toBe(6);
    expect(zh.some(item => item.name.includes('林清歌') || item.name.includes('苏晚晴') || item.name.includes('陆修远'))).toBe(false);

    const ja = suggestOfflineNames({
      lang: 'ja',
      style: 'modern',
      existingNames: ['白石 詩織'],
      count: 6,
      seed: 2,
    });
    expect(ja.length).toBe(6);
    expect(ja.every(item => Boolean(item.reading))).toBe(true);
    expect(ja.some(item => item.name.includes('白石 詩織'))).toBe(false);
  });

  it('G02: requires explicit authorization, extracts abstract traits without quoting sample text, and clears on removal', () => {
    const sample = '我推开铁门。雨点打在石阶上。「你来晚了。」她转过身，目光像刀锋一样冷静。';
    expect(() => analyzeStyleSample(sample, 'zh', false)).toThrow('授权');

    const profile = analyzeStyleSample(sample, 'zh', true);
    expect(profile.charCount).toBeGreaterThan(0);
    expect(profile.dialogueRatio).toBeGreaterThan(0);
    expect(profile.abstractTraits.join('\n')).not.toContain('推开铁门');
    expect(profile.abstractTraits.join('\n')).not.toContain('你来晚了');

    saveStyleProfile('proj-style', profile);
    expect(loadStyleProfile('proj-style')?.pacingLabel).toBe(profile.pacingLabel);

    clearStyleProfile('proj-style');
    expect(loadStyleProfile('proj-style')).toBeNull();
  });

  it('G03: replays verifiable provenance chain and marks unprovable/imported intervals as unknown without guessing AI ratio', () => {
    const versions: DocumentVersion[] = [
      { id: 'v1', projectId: 'p1', chapterId: 'c1', revision: 1, content: '导入正文', contentHash: 'h1', reason: 'import', createdAt: 1 },
      { id: 'v2', projectId: 'p1', chapterId: 'c1', revision: 2, content: '手动快照', contentHash: 'h2', reason: 'manual_snapshot', createdAt: 2 },
      { id: 'v3', projectId: 'p1', chapterId: 'c1', revision: 3, content: '采纳候选', contentHash: 'h3', reason: 'accepted_ai_draft', sourceCandidateId: 'cand-1', createdAt: 3 },
      { id: 'v4', projectId: 'p1', chapterId: 'c1', revision: 4, content: '缺失候选', contentHash: 'h4', reason: 'accepted_ai_draft', sourceCandidateId: 'cand-missing', createdAt: 4 },
      { id: 'v5', projectId: 'p1', chapterId: 'c1', revision: 5, content: '恢复正文', contentHash: 'h5', reason: 'restore', parentVersionId: 'v2', createdAt: 5 },
    ];
    const candidates: AICandidate[] = [
      {
        id: 'cand-1', projectId: 'p1', taskType: 'chapter_draft', targetType: 'chapter', targetId: 'c1',
        status: 'accepted', payload: {}, modelInfo: { model: 'test-model' }, createdAt: 3, updatedAt: 3,
      },
    ];

    const chain = buildVersionProvenanceChain(versions, candidates);
    expect(chain[0].kind).toBe('imported_unknown');
    expect(chain[0].verifiable).toBe(false);
    expect(chain[1].kind).toBe('author_manual');
    expect(chain[2].kind).toBe('accepted_candidate');
    expect(chain[2].verifiedCandidateId).toBe('cand-1');
    expect(chain[3].kind).toBe('unknown_interval');
    expect(chain[3].verifiable).toBe(false);
    expect(chain[4].kind).toBe('restored_version');
  });

  it('G04: builds editable illustration prompt strictly from opted-in appearance and scene fields without hidden secrets', () => {
    const hero = newCharacter();
    hero.name = '艾琳';
    hero.hairColor = '银白色';
    hero.hairStyle = '及腰长发';
    hero.eyeColor = '碧蓝';
    hero.outfit = '深蓝学院制服';
    hero.trauma = '隐藏秘密：实为旧帝国皇女';

    const result = buildIllustrationPrompt({
      lang: 'zh',
      selectedCharacters: [hero],
      includeAppearanceFields: { hair: true, eyes: true, outfit: true, accessories: false, build: false },
      scene: { title: '雨夜重逢', location: '旧钟楼天台', time: '深夜', emotion: '克制而紧张', events: '隐藏剧情伏笔' },
      includeSceneLocation: true,
      includeSceneMood: true,
      customFocus: '逆光半身特写',
    });

    expect(result.prompt).toContain('艾琳');
    expect(result.prompt).toContain('银白色');
    expect(result.prompt).toContain('旧钟楼天台');
    expect(result.prompt).toContain('逆光半身特写');
    expect(result.prompt).not.toContain('旧帝国皇女');
    expect(result.prompt).not.toContain('隐藏剧情伏笔');
  });
});
