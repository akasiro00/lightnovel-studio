import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import GenrePresetPicker from '../../src/components/GenrePresetPicker';
import { makeProject } from '../database/fixtures';

it('explains reversible trope choices, custom entry, and where starter fields are edited', () => {
  const html = renderToStaticMarkup(createElement(GenrePresetPicker, {
    project: { ...makeProject(0), genre: '异世界奇幻' },
    onChange: vi.fn(),
    onNavigate: vi.fn(),
  }));

  expect(html).toContain('再次点击即可取消');
  expect(html).toContain('添加并启用');
  expect(html).toContain('自定义反套路方向');
  expect(html).toContain('编辑主题与情感曲线');
  expect(html).toContain('编辑世界限制');
  expect(html).toContain('已有内容不会被覆盖');
});
