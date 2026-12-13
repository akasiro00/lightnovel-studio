import { z } from 'zod';

export const episodeAppendSchema = z.object({
  kind: z.literal('episode_append'), version: z.literal(1), inputVersion: z.literal(2),
  inputDigest: z.string().regex(/^[a-f0-9]{64}$/), tailChapterId: z.string().min(1).nullable(),
  tailNumber: z.number().int().nonnegative(), arcSize: z.number().int().min(0).max(499),
  count: z.number().int().min(1).max(20), episodes: z.array(z.object({
    number: z.number().int().positive(), title: z.string().trim().min(1), summary: z.string().trim().min(1),
  }).strict()).min(1).max(20),
}).strict().refine(p => p.count === p.episodes.length && p.count + p.arcSize <= 500 && p.arcSize <= p.tailNumber
  && (p.tailChapterId === null) === (p.tailNumber === 0) && p.episodes.every((e,i) => e.number === p.arcSize + i + 1),
  '追加话纲的数量、篇容量或编号无效');
export type EpisodeAppend = z.infer<typeof episodeAppendSchema>;
export function isAppend(value: unknown): value is {kind: 'episode_append'} {
  return !!value && typeof value === 'object' && 'kind' in value && value.kind === 'episode_append';
}
