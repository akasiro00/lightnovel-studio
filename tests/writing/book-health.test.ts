import { expect, it } from 'vitest';
import { makeProject, makeCharacter } from '../database/fixtures';
import { checkVoices, nextAction, threadReminder, handoff } from '../../src/services/book-health';
import type { PlotThread } from '../../src/v2-types';

it('flags only attributed dialogue, with time-dependent address and exact line', () => {
  const p = makeProject();
  const lead = p.characters[0];
  lead.voice = { enabled: true, pronoun: '私', register: 'polite', phrase: '', style: '', trigger: '', frequency: 'off' };
  lead.addressRules = [{ targetId: 'b', timelineId: 'main', from: 2, address: '葵さん' }];
  p.characters.push({ ...makeCharacter('b'), name: '葵' });
  p.chapters[0].content = '洛晴「葵、待って」';
  p.chapters[1].content = '「俺は行く」\r\n洛晴：「俺は葵と行く」';
  const issues = checkVoices(p);
  expect(issues).toHaveLength(2);
  expect(issues.every(i => i.line === 2 && i.chapterId === 'chapter-2')).toBe(true);
  expect(issues[1].tip).toContain('葵さん');
});
it('selects the actual preceding chapter, detects gaps and keeps planning distinct from a payoff', () => {
  const p = makeProject(9);
  p.chapters[7].content = '';
  expect(nextAction(p).chapterId).toBe('chapter-8');
  expect(handoff(p, 'chapter-8').ending).toBe('正文7');
  expect(handoff(p, 'chapter-9').ending).toBe('');
  const thread: PlotThread = { id: 't', projectId: p.id, type: 'promise', title: '钟', description: '', introducedAt: { timelineId: 'main', order: 1 }, status: 'open', sourceIds: [], payoffSourceIds: [], createdAt: 0, updatedAt: 0 };
  expect(threadReminder(thread, 9)).toContain('未推进');
  expect(threadReminder({ ...thread, status: 'resolved' }, 9)).toBe('');
  expect(threadReminder({ ...thread, milestone: 'planned' }, 9)).toContain('未埋设');
});
