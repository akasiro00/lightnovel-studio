import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { CollaborationPicker } from '../../src/components/CollaborationPicker';
import { allowsCollaboration, assertCollaboration } from '../../src/services/collaboration';
import { applyChatPatchToProject, buildChatSystemPrompt, stageChatApplication } from '../../src/services/chat-service';
import { makeProject } from '../database/fixtures';

const intents = ['review', 'plan', 'draft', 'batch', 'memory', 'autoMemory'] as const;
for (const [mode, permissions] of [
  ['editor', [true, false, false, false, false, false]],
  ['coauthor', [true, true, true, false, true, true]],
  ['smart', [true, true, true, true, true, true]],
  [undefined, [true, true, true, true, true, true]],
] as const) {
  intents.forEach((intent, index) => it(`${mode ?? 'legacy'} / ${intent}`, () => {
    const project = { collaborationMode: mode };
    expect(allowsCollaboration(project, intent)).toBe(permissions[index]);
    if (permissions[index]) assertCollaboration(project, intent);
    else expect(() => assertCollaboration(project, intent)).toThrow(/编辑陪写|人机共创/);
  }));
}

it('shows the legacy default without applying it', () => {
  const onChange = vi.fn();
  const html = renderToStaticMarkup(createElement(CollaborationPicker, { project: makeProject(), onChange }));
  expect(html).toContain('协作方式');
  expect(html).toMatch(/<option[^>]*selected[^>]*>智能创作/);
  expect(onChange).not.toHaveBeenCalled();
});

it('editor chat gives feedback only in both languages and cannot apply a patch', () => {
  const project = { ...makeProject(), collaborationMode: 'editor' as const };
  const zh = buildChatSystemPrompt(project, { kind: 'world' });
  expect(zh).toContain('不得代写');
  expect(zh).not.toContain('除非作者');
  expect(buildChatSystemPrompt({ ...project, lang: 'ja' }, { kind: 'world' })).toContain('代筆');
  expect(() => applyChatPatchToProject(project, { kind: 'story_outline' }, { summary: '更改' })).toThrow(/编辑陪写/);
});

it.each(['chapter_append', 'chapter_replace', 'chapter_outline'] as const)('checks the live session before chat %s', async kind => {
  const project = makeProject();
  const session = { saveNow: vi.fn(), getCurrent: () => ({ ...project, collaborationMode: 'editor' as const }),
    reload: vi.fn(), onError: vi.fn(), runExclusive: vi.fn() };
  await expect(stageChatApplication({ project, session, target: { kind, chapterId: 'chapter-1' },
    messages: [{ id: '1', role: 'user', content: '请代写', createdAt: 1 }] })).rejects.toThrow(/编辑陪写/);
  expect(session.saveNow).not.toHaveBeenCalled();
});
