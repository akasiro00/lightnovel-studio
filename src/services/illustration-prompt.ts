import type { Character, Chapter, Lang, Scene } from '../types';

export interface IllustrationPromptInput {
  lang: Lang;
  selectedCharacters: readonly Character[];
  includeAppearanceFields: {
    hair: boolean;
    eyes: boolean;
    outfit: boolean;
    accessories: boolean;
    build: boolean;
  };
  scene?: Pick<Scene, 'title' | 'location' | 'time' | 'emotion' | 'events'>;
  chapter?: Pick<Chapter, 'number' | 'title'>;
  includeSceneLocation: boolean;
  includeSceneMood: boolean;
  customFocus?: string;
}

export interface IllustrationPromptPreview {
  prompt: string;
  includedSources: string[];
  excludedNote: string;
}

/**
 * 纯本地拼装可编辑文字插画提示词：
 * - 仅使用作者明确勾选的外貌字段与当前场景要素；
 * - 默认绝不读取全书正文、大纲或隐藏记忆；
 * - 绝不调用任何图片生成接口。
 */
export function buildIllustrationPrompt(input: IllustrationPromptInput): IllustrationPromptPreview {
  const ja = input.lang === 'ja';
  const includedSources: string[] = [];
  const lines: string[] = [];

  if (input.selectedCharacters.length > 0) {
    const charDescriptions = input.selectedCharacters.map(char => {
      const traits: string[] = [];
      if (input.includeAppearanceFields.hair) {
        const hair = [char.hairColor, char.hairStyle].filter(Boolean).join(ja ? 'の' : '、');
        if (hair) traits.push(ja ? `髪：${hair}` : `发型与发色：${hair}`);
      }
      if (input.includeAppearanceFields.eyes) {
        const eyes = [char.eyeColor, char.eyeShape].filter(Boolean).join(ja ? '・' : '、');
        if (eyes) traits.push(ja ? `瞳：${eyes}` : `眼瞳：${eyes}`);
      }
      if (input.includeAppearanceFields.build) {
        const build = [char.height, char.build, char.skin].filter(Boolean).join(' / ');
        if (build) traits.push(ja ? `体格：${build}` : `体型与肤质：${build}`);
      }
      if (input.includeAppearanceFields.outfit && char.outfit.trim()) {
        traits.push(ja ? `衣装：${char.outfit.trim()}` : `服装：${char.outfit.trim()}`);
      }
      if (input.includeAppearanceFields.accessories && char.accessories.trim()) {
        traits.push(ja ? `小物：${char.accessories.trim()}` : `特征配饰：${char.accessories.trim()}`);
      }
      includedSources.push(`${ja ? '人物外見' : '角色外貌'} · ${char.name}`);
      return traits.length > 0
        ? `- ${char.name}：${traits.join(ja ? '、' : '；')}`
        : `- ${char.name}（${ja ? '選択済みの外見項目は未記入' : '所选外貌字段暂未填写'}）`;
    });
    lines.push(ja ? '【登場人物（選択項目のみ）】' : '【画面人物（仅含已勾选外貌）】', ...charDescriptions);
  }

  const sceneParts: string[] = [];
  if (input.includeSceneLocation && input.scene) {
    const place = [input.scene.time, input.scene.location].filter(Boolean).join(' · ');
    if (place) {
      sceneParts.push(ja ? `時間と場所：${place}` : `时间与地点：${place}`);
      includedSources.push(ja ? 'シーン場所・時間' : '当前场景时间与地点');
    }
  }
  if (input.includeSceneMood && input.scene?.emotion?.trim()) {
    sceneParts.push(ja ? `雰囲気・感情：${input.scene.emotion.trim()}` : `氛围与情绪：${input.scene.emotion.trim()}`);
    includedSources.push(ja ? 'シーン雰囲気' : '当前场景氛围');
  }
  if (sceneParts.length > 0) {
    lines.push(ja ? '【シーン要素】' : '【场景要素】', ...sceneParts.map(s => `- ${s}`));
  }

  if (input.customFocus?.trim()) {
    lines.push(ja ? '【構図・追加指定】' : '【构图与补充要求】', `- ${input.customFocus.trim()}`);
    includedSources.push(ja ? '作者の追加指定' : '作者手动补充要求');
  }

  if (lines.length === 0) {
    return {
      prompt: '',
      includedSources: [],
      excludedNote: ja
        ? '未選択のためプロンプトは空です。全文・隠し記憶は含まれず、画像生成APIも呼び出しません。'
        : '尚未勾选任何人物外貌或场景要素；默认不含全书正文或隐藏记忆，且不调用图片接口。',
    };
  }

  const styleLine = ja
    ? '【画風ガイド】ライトノベル挿絵調、繊細な光影、キャラクターの表情と視線を際立たせる構図。'
    : '【画风参考】轻小说插画风格，细腻光影与层次感，突出人物表情与构图张力。';
  lines.push(styleLine);

  return {
    prompt: lines.join('\n'),
    includedSources,
    excludedNote: ja
      ? 'プレビュー内容のみ使用（全書本文・未公開設定・隠し記憶は除外／画像API呼び出しなし）。'
      : '仅使用以上勾选字段（默认排除全书正文与隐藏记忆；仅输出可编辑文字提示词，不调用生图接口）。',
  };
}
