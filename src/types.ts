export type View = 'workshop' | 'chat' | 'world' | 'characters' | 'story' | 'volumes' | 'plot' | 'write' | 'revise' | 'prompts' | 'memory' | 'candidates' | 'context' | 'settings' | 'edition' | 'publish' | 'health' | 'reference';
export type Lang = 'zh' | 'ja';
export type WritingMode = 'bunko' | 'web';
export type CollaborationMode = 'editor' | 'coauthor' | 'smart';

export interface WebSerialConfig {
  episodeTargetLength?: number;
  rollingCount?: number;
  finaleUnlocked?: boolean;
}

export type VersionReason =
  | 'manual_snapshot' | 'auto_checkpoint' | 'before_ai_rewrite'
  | 'accepted_ai_draft' | 'restore' | 'import';

export type SaveStatus = 'clean' | 'dirty' | 'saving' | 'saved' | 'error';

export interface SaveState {
  status: SaveStatus;
  lastSavedAt?: number;
  errorMessage?: string;
  pendingChanges: number;
}

export interface CharacterRelation {
  name: string;
  type: string;
  feeling: string;
}

export interface CharacterVersion {
  id: string;
  label: string; // e.g. "第1-3章", "觉醒后"
  appearance: string;
  personality: string;
  speech: string;
}

export type CharacterTrait = 'personalityKeywords' | 'publicFace' | 'privateFace' | 'goal' | 'weaknesses' | 'arc' | 'habits' | 'speech';

export type SpeechOccasion = 'general' | 'public' | 'private';

export interface CharacterVoice {
  enabled: boolean;
  pronoun: string;
  register: 'casual' | 'polite' | 'adaptive';
  style: string;
  phrase: string;
  trigger: string;
  frequency: 'off' | 'rare' | 'occasional';
}

export interface AddressRule {
  targetId: string;
  timelineId: string;
  from: number;
  address: string;
  occasion?: SpeechOccasion;
}

export interface Character {
  archetype?: { id: string; voiceId: string; revision: number };
  lockedTraits?: CharacterTrait[];
  addressRules?: AddressRule[];
  voice?: CharacterVoice;
  id: string;
  name: string;
  role: '主角' | '女主' | '反派' | '配角' | '其他';
  age: string;
  gender: string;
  height: string;
  build: string;
  affiliation: string;
  // 外貌
  hairStyle: string;
  hairColor: string;
  eyeColor: string;
  eyeShape: string;
  skin: string;
  outfit: string;
  accessories: string;
  // 性格
  personalityKeywords: string;
  publicFace: string;
  privateFace: string;
  strengths: string;
  weaknesses: string;
  speech: string; // 口调/一人称
  // 内心
  trauma: string;
  motivation: string;
  goal: string;
  arc: string;
  // 癖好
  habits: string;
  likes: string;
  dislikes: string;
  // 关系
  relations: CharacterRelation[];
  // 章节版本（人物成长/黑化等）
  versions: CharacterVersion[];
  notes: string;
  createdAt: string;
}

export interface Scene {
  id: string;
  title: string;
  location: string;
  time: string;
  pov: string;
  characters: string;
  events: string;
  emotion: string;
  keyDialogue: string;
  foreshadowing: string;
  objective?: string;
  conflict?: string;
  turn?: string;
  outcome?: string;
  povEntityId?: string;
  participantEntityIds?: string[];
  locationEntityId?: string;
  timelineId?: string;
  storyOrder?: number;
  targetLength?: number;
  drafted?: boolean;
}

export interface Chapter {
  id: string;
  volumeId: string;
  outlineStale?: boolean;
  number: number;
  title: string;
  summary: string;
  scenes: Scene[];
  content: string;
  wordCount: number;
  createdAt: string;
  currentVersionId?: string;
  status?: 'planned' | 'draft' | 'complete';
}

export interface Volume {
  id: string;
  number: number;
  title: string;
  outline: string;
  outlineStale?: boolean;
  targetChapterCount: number;
}

export interface WorldBuilding {
  overview: string;
  geography: string;
  organizations: string;
  magicSystem: string;
  constraints: string; // 世界制约：不存在的词汇/概念
  era: string;
  notes: string;
}

export interface GlossaryTerm {
  source: string;
  japanese: string;
  reading: string;
  aliases: string[];
  category: 'person' | 'place' | 'other';
  locked: boolean;
  fromChapter: number;
}

export interface Project {
  glossary?: GlossaryTerm[];
  writingSamples?: Partial<Record<Lang, string>>;
  id: string;
  title: string;
  genre: string;
  lang: Lang;        // 写作语言：zh 中文 | ja 日文
  theme: string;
  summary: string;
  subversionOps?: string[];
  customSubversionOps?: string[];
  storyOutline: string;
  volumes: Volume[];
  emotionCurve: string;
  targetLength: string;
  targetChapterCount?: number;
  writingMode?: WritingMode;
  collaborationMode?: CollaborationMode;
  chapterTargetLength?: number;
  webSerial?: WebSerialConfig;
  world: WorldBuilding;
  characters: Character[];
  chapters: Chapter[];
  foreshadowing: string;
  createdAt: string;
  updatedAt: string;
}

export interface AIMessage {
  role: 'user' | 'assistant';
  content: string;
}
